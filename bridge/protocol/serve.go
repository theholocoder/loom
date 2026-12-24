// Package protocol is the bridge's side of the protocol main speaks over the
// bridge's stdio: frames of a 4-byte big-endian length followed by a JSON
// message. Main sends requests ({id, method, params}); the bridge answers each
// with a response carrying the same id and either a result or an error.
package protocol

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"runtime"
	"sync"
	"time"

	"github.com/theholocoder/loom/bridge/report"
)

const ProtocolVersion = 9

// MaxFrameSize bounds a single frame so a corrupt length can't make the
// bridge allocate without limit.
const MaxFrameSize = 16 << 20

type Info struct {
	Version    string
	Executable string
}

type Machine struct {
	Shell          string
	Environ        []string
	Home           string
	ShellTimeout   time.Duration
	WSL            string
	StopGrace      time.Duration
	ClaudeUsageURL string
}

type request struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

type response struct {
	ID     json.RawMessage `json:"id"`
	Result any             `json:"result,omitempty"`
	Error  *Error          `json:"error,omitempty"`
}

type Error struct {
	Code         string `json:"code"`
	Message      string `json:"message"`
	RetryAfterMs int64  `json:"retryAfterMs,omitempty"`
}

type handshakeResult struct {
	ProtocolVersion int    `json:"protocolVersion"`
	Version         string `json:"version"`
	OS              string `json:"os"`
	Arch            string `json:"arch"`
	Home            string `json:"home"`
	Executable      string `json:"executable,omitempty"`
	Address         string `json:"address,omitempty"`
}

func Serve(r io.Reader, w io.Writer, info Info, machine Machine) error {
	out := &writer{w: w}
	ctx, cancel := context.WithCancel(context.Background())
	if machine.ClaudeUsageURL == "" {
		machine.ClaudeUsageURL = claudeUsageURL
	}
	s := &server{out: out, info: info, home: machine.Home, wsl: machine.WSL, claudeUsageURL: machine.ClaudeUsageURL, environ: machine.Environ, env: newEnvironment(ctx, machine), channels: newChannels(ctx, out, machine.StopGrace, machine.Shell), uploads: newUploads(), clones: newRepositoryClones(), leads: newLeadCalls(ctx, out)}
	var inFlight sync.WaitGroup
	defer s.channels.wait()
	defer s.uploads.abortAll()
	defer s.clones.discardAll()
	defer inFlight.Wait()
	defer cancel()
	for {
		payload, err := readFrame(r)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		var req request
		if err := json.Unmarshal(payload, &req); err != nil || len(req.ID) == 0 {
			if err := out.write(response{ID: json.RawMessage("null"), Error: &Error{Code: "bad_request", Message: "frame is not a request"}}); err != nil {
				return err
			}
			continue
		}
		inFlight.Add(1)
		go func() {
			defer inFlight.Done()
			defer report.Recover()
			// A reply that can't be written means main has gone; the read
			// loop sees the same and ends Serve.
			_ = answer(out, req, s.handle(ctx, req))
		}()
	}
}

type server struct {
	out            *writer
	info           Info
	home           string
	env            *environment
	channels       *channels
	uploads        *uploads
	clones         *repositoryClones
	leads          *leadCalls
	wsl            string
	environ        []string
	claudeUsageURL string
}

func (s *server) handle(ctx context.Context, req request) response {
	reply := func(result any, err *Error) response {
		if err != nil {
			return response{ID: req.ID, Error: err}
		}
		return response{ID: req.ID, Result: result}
	}
	switch req.Method {
	case "handshake":
		return reply(handshakeResult{
			ProtocolVersion: ProtocolVersion,
			Version:         s.info.Version,
			OS:              runtime.GOOS,
			Arch:            runtime.GOARCH,
			Home:            s.home,
			Executable:      s.info.Executable,
			Address:         s.leads.address(),
		}, nil)
	case "ping":
		return reply(struct{}{}, nil)
	case "environment.get":
		return reply(environmentResult{Source: s.env.get().Source}, nil)
	case "environment.reload":
		return reply(environmentResult{Source: s.env.reload().Source}, nil)
	case "exec":
		var params execParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(runCommand(ctx, s.env.get(), params))
	case "launch":
		var params launchParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(launch(s.env.get(), params))
	case "files.exists":
		var params existsParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(pathExists(params))
	case "files.checkFolder":
		var params folderParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(checkFolder(params))
	case "files.copyIncluded":
		var params copyIncludedParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(copyIncluded(ctx, s.env.get(), params))
	case "files.copyUncommitted":
		var params copyUncommittedParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(copyUncommitted(ctx, s.env.get(), params))
	case "files.write":
		var params fileWriteParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(writeFile(params))
	case "files.upload.begin":
		var params uploadBeginParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.uploads.begin(params))
	case "files.upload.chunk":
		var params uploadChunkParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.uploads.chunk(params))
	case "files.upload.end":
		var params uploadParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.uploads.end(params))
	case "files.upload.abort":
		var params uploadParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.uploads.abort(params))
	case "files.copyTo":
		var params copyToParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(copyTo(params))
	case "files.remove":
		var params removeParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(removePath(params))
	case "files.list":
		var params listParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(listFolder(params))
	case "files.walk":
		var params walkParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(walkFiles(params))
	case "files.readImage":
		var params localFileParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(readImage(params))
	case "files.readPage":
		var params localFileParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(readPage(params))
	case "files.keepImage":
		var params keepImageParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(keepImage(params))
	case "files.stat":
		var params statParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(statFiles(params))
	case "files.ignored":
		var params ignoredParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(listIgnored(ctx, s.env.get(), params))
	case "files.readIgnored":
		var params readIgnoredParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(readIgnored(ctx, s.env.get(), params))
	case "clone.check":
		var params cloneCheckParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(checkCloneFolder(params))
	case "clone.run":
		var params cloneRunParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.clones.run(ctx, s.env.get(), s.out, params))
	case "clone.writeFile":
		var params cloneFileParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.clones.writeFile(params))
	case "clone.place":
		var params cloneParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.clones.place(ctx, s.env.get(), params))
	case "clone.discard":
		var params cloneParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.clones.discard(params))
	case "opencode.probe":
		var params probeParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(probeOpencode(ctx, s.env.get(), params))
	case "opencode.subagents":
		var params subagentsParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(opencodeSubagents(ctx, s.env.get(), params))
	case "claude.conversations":
		var params claudeConversationsParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(claudeConversations(s.env.get(), s.home, params))
	case "claude.steps":
		var params claudeStepsParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(claudeSteps(s.env.get(), s.home, params))
	case "claude.skill":
		var params claudeSkillParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(claudeSkill(s.env.get(), s.home, params))
	case "claude.skills":
		var params claudeSkillsParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(claudeSkills(s.env.get(), s.home, params))
	case "claude.limits":
		return reply(claudeLimits(ctx, s.env.get(), s.home, s.claudeUsageURL))
	case "wsl.list":
		return reply(s.listWSL(ctx))
	case "wsl.bridge":
		var params wslBridgeParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.findWSLBridge(ctx, params))
	case "wsl.install":
		var params wslBridgeParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.installWSLBridge(ctx, params))
	case "channel.open":
		var params openParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.channels.start(s.env.get(), params))
	case "channel.write":
		var params writeParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.channels.write(params))
	case "channel.ack":
		var params ackParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.channels.ack(params))
	case "channel.close":
		var params channelParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.channels.closeStdin(params))
	case "channel.resize":
		var params resizeParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.channels.resize(params))
	case "lead.answer":
		var params leadAnswerParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.leads.answer(params))
	case "listeners.list":
		return reply(s.listListeners())
	case "listeners.stop":
		var params stopListenerParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.stopListener(params))
	case "channel.kill":
		var params channelParams
		if err := decodeParams(req.Params, &params); err != nil {
			return reply(nil, err)
		}
		return reply(s.channels.kill(params))
	default:
		return reply(nil, &Error{Code: "unknown_method", Message: fmt.Sprintf("unknown method %q", req.Method)})
	}
}

func decodeParams(raw json.RawMessage, into any) *Error {
	if len(raw) == 0 {
		raw = json.RawMessage("{}")
	}
	if err := json.Unmarshal(raw, into); err != nil {
		return &Error{Code: "bad_params", Message: err.Error()}
	}
	return nil
}

func readFrame(r io.Reader) ([]byte, error) {
	header := make([]byte, 4)
	if _, err := io.ReadFull(r, header); err != nil {
		if errors.Is(err, io.ErrUnexpectedEOF) {
			return nil, fmt.Errorf("truncated frame header: %w", err)
		}
		return nil, err
	}
	size := binary.BigEndian.Uint32(header)
	if size > MaxFrameSize {
		return nil, fmt.Errorf("frame of %d bytes exceeds the %d byte limit", size, MaxFrameSize)
	}
	payload := make([]byte, size)
	if _, err := io.ReadFull(r, payload); err != nil {
		return nil, fmt.Errorf("truncated frame: %w", err)
	}
	return payload, nil
}

// answer writes req's answer, or, when that is too big for a frame, a
// too_large error in its place: main fails that one request rather than
// dropping the bridge, and every Session of its Environment with it (issue
// #260).
func answer(out *writer, req request, res response) error {
	err := out.write(res)
	if !errors.Is(err, errTooLarge) {
		return err
	}
	// Which method answered too much, and how much, says nothing private.
	report.Capture(fmt.Errorf("%s answered %w", req.Method, err))
	return out.write(response{ID: req.ID, Error: &Error{Code: "too_large", Message: fmt.Sprintf("the bridge's answer to %s was %v", req.Method, err)}})
}

var errTooLarge = errors.New("too large for a frame")

type writer struct {
	mu sync.Mutex
	w  io.Writer
}

func (w *writer) write(msg any) error {
	var encoded bytes.Buffer
	encoder := json.NewEncoder(&encoded)
	// Main reads JSON, not HTML: `<`, `>` and `&` needn't take six bytes each.
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(msg); err != nil {
		return err
	}
	payload := bytes.TrimSuffix(encoded.Bytes(), []byte("\n"))
	if len(payload) > MaxFrameSize {
		return fmt.Errorf("%d bytes, over the %d byte limit: %w", len(payload), MaxFrameSize, errTooLarge)
	}
	frame := make([]byte, 4+len(payload))
	binary.BigEndian.PutUint32(frame, uint32(len(payload)))
	copy(frame[4:], payload)
	w.mu.Lock()
	defer w.mu.Unlock()
	_, err := w.w.Write(frame)
	return err
}
