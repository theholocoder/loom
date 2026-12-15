// The prompt box under a Session's conversation, and the New Session one:
// files and images attached to the message, comments on the diff going with
// it, @-mentions of the working copy's files and of Subagents, and `/` for the agent's skills
// and commands.
import { ArrowUp, Bot, Box, ClipboardPaste, Copy, FileText, Folder, FolderGit2, ListPlus, MessageSquareCode, MessageSquareQuote, Paperclip, Reply, Scissors, Sparkles, Square, SquareSlash, SquareTerminal, User, X, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { attachmentFileName, attachmentReference, bytesLabel, diffCommentRange, isConversationComment, isImage, MAX_ATTACHMENT_BYTES, MAX_PASTED_ATTACHMENT_BYTES, type AgentCommand, type LoomApi, type MessageComment, type NewAttachment, type SkillSource, type SubagentType } from '../shared/api';
import { useApi } from './api';
import { AttachmentChip } from './Attachments';
import { splitDetails } from '../shared/errors';
import { addToContextMenu, copyText } from './ContextMenu';
import { useKeptState } from './drafts';
import { Popover, stepIndex } from './Popover';
import { PromptEditor, type PromptHandle } from './PromptEditor';

/** The most files and folders an @-mention suggests at once. */
const MAX_SUGGESTED = 50;

/**
 * The prompt box, with the agent's label and `tools` in its toolbar. Enter
 * sends, Shift+Enter adds a line. `onSend` resolves to whether to clear it.
 */
export function Composer({
  agent,
  agentPicker,
  placeholder,
  tips = false,
  disabled = false,
  tools,
  focusRequest = 0,
  onSend,
  onDraftChange,
  canSendEmpty = false,
  held = false,
  canAttach = true,
  dock,
  clearKey,
  queueing = false,
  onStop,
  stopLabel,
  queue,
  remarks,
  gauge,
  loadFiles,
  loadSubagentTypes,
  commands = NO_COMMANDS,
  refreshCommands,
  comments = [],
  onRemoveComment,
  onEditComment,
  reply,
  onRemoveReply,
  onEscape,
  onDisabledWithFocus,
  draftKey,
}: {
  /** The agent the Session runs on, shown as a label unless `agentPicker` is given. */
  agent: string;
  /** Shown in place of the agent's label: a picker of the agent to start with, or null for nothing. */
  agentPicker?: ReactNode;
  placeholder: string;
  /** Whether the placeholder goes on to say what @ and / do: for a new message, not an answer. */
  tips?: boolean;
  disabled?: boolean;
  tools?: ReactNode;
  /** Changing it focuses the prompt box. */
  focusRequest?: number;
  onSend: (prompt: string, attachments: NewAttachment[], sent: SentDraft) => Promise<boolean>;
  /** Called with the prompt as the user types it. */
  onDraftChange?: (draft: string) => void;
  /** Whether an empty prompt can be sent. */
  canSendEmpty?: boolean;
  /** Whether sending waits for something outside the prompt box to be put right, such as a branch name; the prompt stays editable. */
  held?: boolean;
  /** Whether files can go with the message: not with an answer to a question. */
  canAttach?: boolean;
  /** What sits on the prompt box, part of it: the panel of a question it answers. With it, the prompt box gives only that answer: no toolbar, the panel's buttons going on. */
  dock?: ReactNode;
  /** Changing it empties the prompt box: what was typed was for something else, such as another question. */
  clearKey?: string;
  /** Whether what is sent joins the queue, the agent working: the button says Queue. */
  queueing?: boolean;
  /** Given while the agent works, Stop interrupting its run, or while only Background commands run, Stop ending them. */
  onStop?: () => void;
  stopLabel?: string;
  /** The Session's queue, shown above the prompt box. */
  queue?: ReactNode;
  /** What the controls under the prompt box have to say, such as why sending failed: shown just above it. */
  remarks?: ReactNode;
  /** How full the agent's context is, by the send button. */
  gauge?: ReactNode;
  /** Lists the working copy's files, for @-mentions; asked again each time one starts. */
  loadFiles?: () => Promise<string[]>;
  loadSubagentTypes?: LoadSubagentTypes;
  /** What `/` offers: the agent's skills and commands (see `useAgentCommands`). */
  commands?: AgentCommand[];
  /** Given, it is called each time a `/` starts the prompt, to ask for `commands` again: the user may have added a skill. */
  refreshCommands?: () => void;
  /** The comments on the diff or the conversation that go with what is sent, shown as chips; whoever gives them clears them once sent. */
  comments?: MessageComment[];
  onRemoveComment?: (index: number) => void;
  /** Given, a click on a comment's chip edits its note. */
  onEditComment?: (index: number, note: string) => void;
  reply?: string;
  onRemoveReply?: () => void;
  /** Given, Escape with no menu open runs it, to take the focus out of the prompt box. */
  onEscape?: () => void;
  /** The prompt box is being disabled with the focus in it, which it can't keep: where the focus goes instead. */
  onDisabledWithFocus?: () => void;
  /** Given, what is typed and attached is kept as its draft until sent, to be there again the next time a composer has it (see `useKeptState`). */
  draftKey?: string;
}) {
  const id = useId();
  const [draft, setDraftState] = useKeptState(draftKey, 'text', '');
  const [caret, setCaret] = useKeptState(draftKey, 'caret', 0);
  const setDraft = (value: string, at = value.length) => {
    setDraftState(value);
    setCaret(at);
  };
  // Also with a draft kept from before, which whoever listens hasn't seen.
  useEffect(() => {
    onDraftChange?.(draft);
  }, [draft]);
  const prompt = useRef<PromptHandle>(null);
  useEffect(() => {
    if (focusRequest) prompt.current?.focus();
  }, [focusRequest]);
  /** Whether the prompt box has the focus, or had it until it was disabled. */
  const focused = useRef(false);
  // Before the browser drops the focus of the disabled field to the page, where keys typed would run shortcuts.
  const handOnFocus = useRef(onDisabledWithFocus);
  handOnFocus.current = onDisabledWithFocus;
  useLayoutEffect(() => {
    if (!disabled || !(focused.current || prompt.current?.hasFocus())) return;
    focused.current = false;
    handOnFocus.current?.();
  }, [disabled]);
  // Kept with the draft: what it was typed for may have changed while away.
  const [clearedFor, setClearedFor] = useKeptState(draftKey, 'clearedFor', clearKey);
  /** The `clearKey` an answer was last sent for, until it changes or the answer fails: typed since, the prompt holds what comes next. */
  const answeredFor = useRef<string>(undefined);
  const latestClearKey = useRef(clearKey);
  latestClearKey.current = clearKey;
  useEffect(() => {
    if (clearedFor === clearKey) return;
    setClearedFor(clearKey);
    if (answeredFor.current !== undefined && answeredFor.current === clearedFor) answeredFor.current = undefined;
    else setDraft('');
  }, [clearKey]);
  /** The files attached so far, each with a key of its own: the same file may be attached twice. */
  const [files, setFiles] = useKeptState<AttachedFile[]>(draftKey, 'files', []);
  const nextKey = useRef(files.reduce((next, { key }) => Math.max(next, key + 1), 0));
  const latestFiles = useRef(files);
  latestFiles.current = files;
  const sendingFiles = useRef<AttachedFile[]>([]);
  const attachable = canAttach && !disabled;
  const attached = attachable ? files : NO_FILES;
  const [sending, setSending] = useState(false);
  const canSend = !disabled && !held && !sending && (canSendEmpty || draft.trim() !== '' || attached.length > 0 || comments.length > 0);
  const picker = useRef<HTMLInputElement>(null);
  const api = useApi();
  /** Why the files last attached were not all taken: some were too big. */
  const [refused, setRefused] = useState<string>();
  /** Attaches the files; pasted, each gets a name no other attachment has, and a reference to it goes in place of the selection. */
  const attach = (added: Iterable<File>, { pasted = false } = {}) => {
    const list = [...added];
    if (!list.length) return;
    const refusals = list.map((file) => tooBigToAttach(api, file));
    const tooBig = refusals.filter(Boolean);
    setRefused(tooBig.length ? tooBig.join(' ') : undefined);
    const taken = list.filter((_, index) => !refusals[index]);
    if (!taken.length) return;
    const names = new Set([...latestFiles.current, ...sendingFiles.current].map(({ name }) => name));
    const entries = taken.map((file): AttachedFile => {
      if (!pasted) return { key: nextKey.current++, file, name: nameOf(file) };
      const name = unusedName(attachmentFileName(nameOf(file)) || nameOf(file), names);
      names.add(name);
      return { key: nextKey.current++, file, name };
    });
    latestFiles.current = [...latestFiles.current, ...entries];
    setFiles(latestFiles.current);
    if (pasted) replaceSelection(entries.map(({ name }) => attachmentReference(name)).join(' '));
  };
  /** Removes an attachment, and its references in the prompt unless another attachment has its name. */
  const detach = (key: number) => {
    const gone = latestFiles.current.find((f) => f.key === key);
    latestFiles.current = latestFiles.current.filter((f) => f.key !== key);
    setFiles(latestFiles.current);
    if (!gone || latestFiles.current.some((f) => f.name === gone.name)) return;
    const reference = attachmentReference(gone.name);
    if (!draft.includes(reference)) return;
    const without = (text: string) => text.replaceAll(` ${reference} `, ' ').replaceAll(reference, '');
    setDraft(without(draft), without(draft.slice(0, caret)).length);
  };

  const menu = useMenu({ draft, caret, commands, loadFiles, loadSubagentTypes });
  // A new `/` lists the skills and commands again, as a new @-mention lists the files.
  const typingCommand = !!commandTyped(draft, caret);
  useEffect(() => {
    if (typingCommand) refreshCommands?.();
  }, [typingCommand]);
  const completing = menu.open?.start;
  const known = useMemo(() => ({ commands, subagents: menu.subagents.map(({ mention }) => mention), paths: menu.paths, attachments: attached.map(({ name }) => name), completing }), [commands, menu.subagents, menu.paths, attached, completing]);
  const fullPlaceholder = withTips(placeholder, {
    mentions: tips && !!loadFiles,
    commands: tips && commands.length > 0,
    diffComments: disabled ? 0 : comments.filter((c) => !isConversationComment(c)).length,
  });

  const send = async (event?: { preventDefault(): void }) => {
    event?.preventDefault();
    if (!canSend) return;
    // Emptied at once, so that what is typed next is a message of its own; put back if it doesn't go.
    const sent = { text: draft, files: attached, for: clearKey };
    setSending(true);
    setDraft('');
    setFiles([]);
    sendingFiles.current = sent.files;
    if (sent.for !== undefined) answeredFor.current = sent.for;
    let accepted = false;
    try {
      const attachments = await Promise.all(sent.files.map((entry) => readAttachment(api, entry.file, entry.name)));
      accepted = await onSend(sent.text, attachments, { text: sent.text, files: sent.files });
    } finally {
      setSending(false);
      sendingFiles.current = [];
      if (!accepted) {
        if (answeredFor.current === sent.for) answeredFor.current = undefined;
        // Not once what it answered is no longer asked; otherwise before what was typed since.
        if (latestClearKey.current === sent.for) {
          let restored = sent.text;
          setDraftState((typed) => (restored = typed && sent.text ? `${sent.text}\n${typed}` : sent.text || typed));
          setCaret(restored.length);
          setFiles((since) => [...sent.files, ...since]);
        }
      }
    }
  };
  /** Puts the menu's highlighted option in the prompt: a skill or command, or the file or Subagent it mentions. */
  const pick = (index: number) => {
    const open = menu.open;
    if (!open) return;
    const option = open.options[index];
    if (!option) return;
    const quoted = open.kind === 'mention' ? (QUOTED_MENTION.exec(draft.slice(open.start))?.[0] ?? '') : '';
    const end = Math.max(caret, open.start + quoted.length);
    const rest = /^\S*\s?/.exec(draft.slice(end))![0];
    prompt.current?.replace(open.start, end + rest.length, `${'mention' in option ? option.mention : `/${option.name}`} `);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // Enter ends a word being composed by an input method; it doesn't send.
    if (event.isComposing) return;
    const open = menu.open;
    if (open && open.options.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        menu.setActive(stepIndex(open.active + (event.key === 'ArrowDown' ? 1 : -1), open.options.length));
        return;
      }
      // Enter on a skill or command typed in full sends it as it is.
      const typed = open.kind === 'command' && draft === `/${open.options[open.active]?.name}`;
      if ((event.key === 'Enter' && !event.shiftKey && !typed) || event.key === 'Tab') {
        event.preventDefault();
        pick(open.active);
        return;
      }
    }
    if (open && event.key === 'Escape') {
      event.preventDefault();
      menu.dismiss();
      return;
    }
    // Left free for the view too: the same Esc leaves Review mode.
    if (onEscape && event.key === 'Escape') {
      onEscape();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) void send(event);
  };
  const onPaste = (event: ClipboardEvent) => {
    if (!attachable || !event.clipboardData?.files.length) return;
    event.preventDefault();
    attach(event.clipboardData.files, { pasted: true });
  };
  /** Puts `text` in place of the prompt's selection, the caret after it, as typing would. */
  const replaceSelection = (text: string) => prompt.current?.replaceSelection(text);
  /** Paste from the menu: an image on the clipboard is attached, as Ctrl+V does; otherwise its text goes in. */
  const pasteFromClipboard = async () => {
    if (attachable) {
      const images = await clipboardImages().catch(() => []);
      if (images.length) {
        attach(images, { pasted: true });
        return;
      }
    }
    const text = await navigator.clipboard.readText();
    if (text) replaceSelection(text);
  };
  /** Cut, Copy and Paste, on a right-click of the prompt. */
  const onContextMenu = (event: ReactMouseEvent) => {
    const { start, end } = prompt.current?.selection() ?? { start: 0, end: 0 };
    const selected = draft.slice(start, end);
    addToContextMenu(event, [
      {
        label: 'Cut',
        icon: Scissors,
        disabled: disabled || !selected,
        run: () => {
          copyText(selected);
          replaceSelection('');
        },
      },
      { label: 'Copy', icon: Copy, disabled: !selected, run: () => copyText(selected) },
      {
        label: 'Paste',
        icon: ClipboardPaste,
        disabled,
        run: () => void pasteFromClipboard().catch((error: unknown) => console.error('could not paste:', error)),
      },
    ]);
  };
  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!attachable || !event.dataTransfer.files.length) return;
    event.preventDefault();
    attach(event.dataTransfer.files);
  };
  const listId = `${id}-menu`;
  const optionId = (index: number) => `${id}-option-${index}`;

  return (
    <form className="composer-wrap" aria-label="Composer" onSubmit={send}>
      {queue}
      {remarks && <div className="composer-remarks">{remarks}</div>}
      {refused && (
        <div className="composer-remarks" role="alert">
          {refused}
        </div>
      )}
      <div className={`composer${dock ? ' docked' : ''}${dock ? ' answering' : ''}`} onDragOver={(event) => attachable && event.preventDefault()} onDrop={onDrop}>
        {dock}
        {menu.open && <MenuList id={listId} open={menu.open} optionId={optionId} onHover={menu.setActive} onPick={pick} />}
        {reply !== undefined && (
          <ul className="attachments" aria-label="Reply">
            <li className="chip comment-chip">
              <span className="chip-edit" title={reply}>
                <Reply className="sm" />
                <span className="what ellipsis">{`Reply · “${quoteSummary(reply)}”`}</span>
              </span>
              {onRemoveReply && (
                <button className="icon-btn sm" type="button" aria-label="Remove reply" title="Remove" onClick={onRemoveReply}>
                  <X className="sm" />
                </button>
              )}
            </li>
          </ul>
        )}
        {comments.length > 0 && (
          <ul className="attachments" aria-label="Comments">
            {comments.map((comment, index) => (
              <CommentChip
                key={`${index}:${commentTarget(comment)}`}
                comment={comment}
                onRemove={onRemoveComment && (() => onRemoveComment(index))}
                onEdit={onEditComment && ((note) => onEditComment(index, note))}
              />
            ))}
          </ul>
        )}
        {attached.length > 0 && (
          <ul className="attachments" aria-label="Attachments">
            {attached.map((entry) => (
              <AttachmentChip key={entry.key} name={entry.name} mimeType={entry.file.type} size={entry.file.size} content={entry.file}>
                <button className="icon-btn sm" type="button" aria-label={`Remove ${entry.name}`} title="Remove" onClick={() => detach(entry.key)}>
                  <X className="sm" />
                </button>
              </AttachmentChip>
            ))}
          </ul>
        )}
        <div onContextMenu={onContextMenu}>
          <PromptEditor
            ref={prompt}
            label="Prompt"
            controls={menu.open ? listId : undefined}
            activeDescendant={menu.open?.options.length ? optionId(menu.open.active) : undefined}
            placeholder={fullPlaceholder}
            disabled={disabled}
            known={known}
            value={draft}
            caret={caret}
            onChange={setDraft}
            onCaret={setCaret}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onFocus={() => {
              focused.current = true;
            }}
            onBlur={() => {
              // Disabled, it loses the focus: still counted as having it, to hand it on (see above).
              if (!disabled) focused.current = false;
              menu.dismiss();
            }}
          />
        </div>
        {/* An answer to the panel's question goes on with the panel's buttons, or Enter: no Send, nor a reply's tools. */}
        {!dock && <div className="ctoolbar">
          {canAttach && (
            <>
              <button className="icon-btn" type="button" title="Attach files or images" aria-label="Attach" disabled={disabled} onClick={() => picker.current?.click()}>
                <Paperclip className="sm" />
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                aria-label="Attach files or images"
                onChange={(event) => {
                  attach(event.target.files ?? []);
                  // The same file can be picked again.
                  event.target.value = '';
                }}
              />
              <span className="sep" aria-hidden />
            </>
          )}
          {agentPicker !== undefined ? agentPicker : (
            <span className="pick" title="Agent" style={{ cursor: 'default' }}>
              <SquareTerminal className="sm" />
              <b>{agent}</b>
            </span>
          )}
          {tools}
          <span className="grow" />
          {gauge}
          {onStop && (
            <button className="send" type="button" aria-label={stopLabel} title={stopLabel} onClick={onStop}>
              <Square />
              Stop
            </button>
          )}
          <button className="primary send" type="submit" disabled={!canSend}>
            {queueing ? <ListPlus /> : <ArrowUp />}
            {queueing ? 'Queue' : 'Send'}
          </button>
        </div>}
      </div>
    </form>
  );
}

/**
 * The placeholder, then what @ and / do, if they're to say, then how many
 * comments on the diff go with the message: "Reply to OpenCode… @ to mention
 * a file or Subagent, / for commands. Your 1 diff comment goes with it."
 */
function withTips(placeholder: string, { mentions, commands, diffComments }: { mentions: boolean; commands: boolean; diffComments: number }): string {
  const keys = [mentions && '@ to mention a file or Subagent', commands && '/ for commands'].filter(Boolean).join(', ');
  const comments = diffComments && `Your ${diffComments} diff ${diffComments === 1 ? 'comment goes' : 'comments go'} with it.`;
  return [placeholder, keys && (comments ? `${keys}.` : keys), comments].filter(Boolean).join(' ');
}

type LoadSubagentTypes = (fresh: boolean) => Promise<SubagentType[]>;

const NO_SUBAGENTS: SubagentType[] = [];
const NO_COMMANDS: AgentCommand[] = [];
const NO_FILES: AttachedFile[] = [];

const QUOTED_MENTION = /^@"\S+ \(\S+\)"/;

type MentionOption = { kind: 'subagent'; mention: string; type: SubagentType } | { kind: 'file' | 'folder'; mention: string; path: string };

type MenuOption = AgentCommand | MentionOption;

function keyOf(option: MenuOption): string {
  return 'mention' in option ? `${option.kind} ${option.mention}` : option.name;
}

/** What the menu over the prompt offers, while open: the skills and commands `/` finds, or the Subagents and files an @-mention finds. */
type OpenMenu =
  | { kind: 'command'; options: AgentCommand[]; active: number; start: number }
  | { kind: 'mention'; options: MentionOption[]; active: number; start: number; loading: boolean; error?: string };

/**
 * The menu over the prompt: `/` as the whole prompt lists the skills and
 * commands matching what follows it, up to a space, and `/` after a space
 * those matching what follows it up to the caret, if any do; `@` after a space, or at the start, lists
 * the Subagents and files matching what follows it up to the caret. Escape closes it until
 * what it was opened for changes.
 */
function useMenu({ draft, caret, commands, loadFiles, loadSubagentTypes }: { draft: string; caret: number; commands: AgentCommand[]; loadFiles?: () => Promise<string[]>; loadSubagentTypes?: LoadSubagentTypes }): {
  open: OpenMenu | undefined;
  /** The agent's Subagents, as last listed. */
  subagents: SubagentType[];
  /** The working copy's files and folders, as last listed. */
  paths: string[];
  setActive: (index: number) => void;
  dismiss: () => void;
} {
  const command = commands.length ? commandTyped(draft, caret) : undefined;
  const mention = !command && loadFiles ? /(^|\s)@([^\s@]*)$/.exec(draft.slice(0, caret)) : null;
  /** Where the mention's `@` is. */
  const mentionStart = mention ? caret - mention[2]!.length - 1 : -1;
  /** What the menu is about: closing it closes it for that only. */
  const trigger = command ? `command:${command.start}` : mention ? `mention:${mentionStart}` : undefined;
  const [dismissed, setDismissed] = useState<string>();
  const [activeKey, setActiveKey] = useState<string>();
  const [files, setFiles] = useState<{ list?: string[]; loading: boolean; error?: string }>({ loading: false });
  const [subagentTypes, setSubagentTypes] = useState<{ list?: SubagentType[]; loading: boolean }>({ loading: false });
  /** The Subagents last listed, kept while they are listed again. */
  const lastSubagents = useRef(NO_SUBAGENTS);
  if (subagentTypes.list) lastSubagents.current = subagentTypes.list;
  // A new mention lists the files again: the agent may have added some.
  const mentionAt = mention ? trigger : undefined;
  useEffect(() => {
    if (!mentionAt || !loadFiles) return;
    let current = true;
    setFiles((was) => ({ ...was, loading: true }));
    loadFiles().then(
      (list) => current && setFiles({ list, loading: false }),
      (error: unknown) => current && setFiles((was) => ({ ...was, loading: false, error: (error as Error).message })),
    );
    if (loadSubagentTypes) {
      setSubagentTypes({ loading: true });
      const show = (list: SubagentType[]) => current && setSubagentTypes({ list, loading: false });
      loadSubagentTypes(false).then(show, () => undefined);
      loadSubagentTypes(true).then(show, () => current && setSubagentTypes((was) => ({ ...was, loading: false })));
    }
    return () => {
      current = false;
    };
  }, [mentionAt]);
  const paths = useMemo(() => withFolders(files.list ?? []), [files.list]);
  const query = (command?.query ?? mention?.[2] ?? '').toLowerCase();
  useEffect(() => setActiveKey(undefined), [trigger, query]);
  useEffect(() => {
    if (dismissed !== undefined && dismissed !== trigger) setDismissed(undefined);
  }, [trigger]);

  const activeAmong = (options: MenuOption[]) => Math.max(0, options.findIndex((option) => keyOf(option) === activeKey));
  let open: OpenMenu | undefined;
  if (trigger !== undefined && dismissed !== trigger) {
    const options = command && matchCommands(commands, query, { byDescription: command.start === 0 });
    const slashIsNotPath = command?.start === 0 || !!options?.length;
    if (command && options && slashIsNotPath) {
      open = { kind: 'command', options, active: activeAmong(options), start: command.start };
    } else if (mention) {
      const options: MentionOption[] = [
        ...matchSubagentTypes(subagentTypes.list ?? [], query).map((type) => ({ kind: 'subagent' as const, mention: type.mention, type })),
        ...matchFiles(paths, query).map((path) => ({ kind: path.endsWith('/') ? ('folder' as const) : ('file' as const), mention: `@${path}`, path })),
      ];
      open = { kind: 'mention', options, active: activeAmong(options), start: mentionStart, loading: (files.loading && !files.list) || (subagentTypes.loading && !subagentTypes.list), ...(files.error ? { error: files.error } : {}) };
    }
  }
  const setActive = (index: number) => {
    const option = open?.options[index];
    if (option) setActiveKey(keyOf(option));
  };
  return { open, subagents: lastSubagents.current, paths, setActive, dismiss: () => setDismissed(trigger) };
}

/** The `/` name being typed, if any: the whole prompt, or a word after a space that the caret ends, and where its `/` is. */
function commandTyped(draft: string, caret: number): { start: number; query: string } | undefined {
  const whole = /^\/(\S*)$/.exec(draft);
  if (whole) return { start: 0, query: whole[1]! };
  const word = /\s\/([^\s/]*)$/.exec(draft.slice(0, caret));
  return word ? { start: caret - word[1]!.length - 1, query: word[1]! } : undefined;
}

/**
 * The skills and commands matching `query`, best first: the one named it,
 * those whose name starts with it, then whose name has it, then, `byDescription`,
 * whose description does; in the order given otherwise.
 */
function matchCommands(commands: AgentCommand[], query: string, { byDescription }: { byDescription: boolean }): AgentCommand[] {
  if (!query) return commands;
  const rank = ({ name, description }: AgentCommand) => {
    const lower = name.toLowerCase();
    if (lower === query) return 0;
    if (lower.startsWith(query)) return 1;
    if (lower.includes(query)) return 2;
    return byDescription && description?.toLowerCase().includes(query) ? 3 : 4;
  };
  return commands
    .map((command) => ({ command, rank: rank(command) }))
    .filter((c) => c.rank < 4)
    .sort((a, b) => a.rank - b.rank)
    .map((c) => c.command);
}

function matchSubagentTypes(types: SubagentType[], query: string): SubagentType[] {
  return types.filter(({ name, mention }) => {
    const lower = name.toLowerCase();
    return mention.toLowerCase().startsWith(`@${query}`) || lower.startsWith(query) || lower.split(/[-_:.]/).some((word) => word.startsWith(query));
  });
}

/** The files, then the folders they are in, each ending in `/`. */
function withFolders(files: string[]): string[] {
  const folders = new Set<string>();
  for (const file of files) {
    for (let slash = file.indexOf('/'); slash !== -1; slash = file.indexOf('/', slash + 1)) folders.add(file.slice(0, slash + 1));
  }
  return [...files, ...[...folders].sort()];
}

/**
 * The files and folders matching `query`, best first: those whose name starts with it,
 * then whose name has it, then whose path does; the shorter name first, the
 * one closest to the exact name.
 */
function matchFiles(files: string[], query: string): string[] {
  if (!query) return files.slice(0, MAX_SUGGESTED);
  const nameStart = (path: string) => path.lastIndexOf('/', path.length - 2) + 1;
  const rank = (path: string) => {
    const lower = path.toLowerCase();
    const name = lower.slice(nameStart(lower)).replace(/\/$/, '');
    if (name.startsWith(query)) return 0;
    if (name.includes(query)) return 1;
    return lower.includes(query) ? 2 : 3;
  };
  return files
    .map((path) => ({ path, rank: rank(path), name: path.length - nameStart(path) }))
    .filter((f) => f.rank < 3)
    .sort((a, b) => a.rank - b.rank || a.name - b.name || a.path.localeCompare(b.path))
    .slice(0, MAX_SUGGESTED)
    .map((f) => f.path);
}

function MenuList({ id, open, optionId, onHover, onPick }: { id: string; open: OpenMenu; optionId: (index: number) => string; onHover: (index: number) => void; onPick: (index: number) => void }) {
  useEffect(() => {
    document.getElementById(optionId(open.active))?.scrollIntoView?.({ block: 'nearest' });
  });
  const option = (index: number, label: string, children: ReactNode) => (
    <div
      key={index}
      id={optionId(index)}
      role="option"
      aria-label={label}
      aria-selected={index === open.active}
      onMouseMove={() => index !== open.active && onHover(index)}
      // Keep the focus in the prompt.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onPick(index)}
    >
      {children}
    </div>
  );
  const empty = open.kind === 'mention' ? (open.loading ? 'Listing…' : open.error ? splitDetails(open.error).message : 'No file or Subagent matches.') : 'Nothing matches.';
  return (
    <div id={id} className="composer-menu" role="listbox" aria-label={open.kind === 'command' ? 'Skills and commands' : 'Files and Subagents'}>
      {open.kind === 'command'
        ? open.options.map((command, index) =>
            option(
              index,
              `/${command.name}`,
              <>
                {command.kind === 'skill' ? <Sparkles className="sm" aria-label="Skill" /> : <SquareSlash className="sm" aria-label="Command" />}
                <span className="cmd-name">
                  <span className="muted">/</span>
                  {command.name}
                </span>
                <span className="cmd-desc">{command.description}</span>
                {command.source && <SourceChip source={command.source} />}
              </>,
            ),
          )
        : open.options.map((entry, index) =>
            entry.kind !== 'subagent'
              ? option(
                  index,
                  entry.path,
                  <>
                    {entry.kind === 'folder' ? <Folder className="sm" aria-label="Folder" /> : <FileText className="sm" />}
                    <span className="tech ellipsis">{entry.path}</span>
                  </>,
                )
              : option(
                  index,
                  entry.mention,
                  <>
                    <Bot className="sm" aria-label="Subagent" />
                    <span className="cmd-name">
                      <span className="muted">@</span>
                      {entry.type.name}
                    </span>
                    <span className="cmd-desc">{entry.type.description}</span>
                  </>,
                ),
          )}
      {open.options.length === 0 && <div className="muted composer-menu-empty">{empty}</div>}
    </div>
  );
}

/** What each skill source is called, and its icon. */
const SOURCES: Record<SkillSource, { label: string; icon: LucideIcon; title: string }> = {
  project: { label: 'Project', icon: FolderGit2, title: "In the Project's checkout" },
  personal: { label: 'Personal', icon: User, title: 'Your own, for every Project' },
  'built-in': { label: 'Built-in', icon: Box, title: "The agent's own" },
};

/** Where a skill comes from, at the end of its row. */
function SourceChip({ source }: { source: SkillSource }) {
  const { label, icon: Icon, title } = SOURCES[source];
  return (
    <span className="chip" title={title}>
      <Icon className="sm" aria-hidden />
      {label}
    </span>
  );
}

/** The images on the clipboard, named as Chromium names a pasted image (`image.png`): one per clipboard item, in its first image type. */
async function clipboardImages(): Promise<File[]> {
  if (typeof navigator.clipboard.read !== 'function') return [];
  const items = await navigator.clipboard.read();
  const images = items.flatMap((item) => {
    const type = item.types.find(isImage);
    return type ? [{ item, type }] : [];
  });
  return Promise.all(images.map(async ({ item, type }) => new File([await item.getType(type)], `image.${type.slice('image/'.length).split('+')[0]}`, { type })));
}

/** What a comment is on, as its chip names it: the range of the diff, or the passage quoted. */
function commentTarget(comment: MessageComment): string {
  return isConversationComment(comment) ? `“${quoteSummary(comment.quote)}”` : diffCommentRange(comment);
}

/** A comment going with the message: what it's on and its note, which a click edits. */
function CommentChip({ comment, onRemove, onEdit }: { comment: MessageComment; onRemove?: () => void; onEdit?: (note: string) => void }) {
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const quoted = isConversationComment(comment);
  const what = commentTarget(comment);
  const Icon = quoted ? MessageSquareQuote : MessageSquareCode;
  // On what shows it rather than the chip, so that it doesn't show over the form.
  const title = `${quoted ? comment.quote : what}\n\n${comment.note}`;
  const content = (
    <>
      <Icon className="sm" />
      <span className={`${quoted ? '' : 'tech '}what ellipsis`}>{what}</span>
      <span className="note ellipsis">{comment.note}</span>
    </>
  );
  return (
    <li className="chip comment-chip">
      {onEdit ? (
        <button ref={trigger} className="chip-edit" type="button" title={title} aria-label={`Edit comment on ${what}`} aria-haspopup="dialog" aria-expanded={editing} onClick={() => setEditing(!editing)}>
          {content}
        </button>
      ) : (
        <span className="chip-edit" title={title}>
          {content}
        </span>
      )}
      {onRemove && (
        <button className="icon-btn sm" type="button" aria-label={`Remove comment on ${what}`} title="Remove" onClick={onRemove}>
          <X className="sm" />
        </button>
      )}
      {editing && onEdit && (
        <CommentNoteForm
          anchor={trigger}
          label={`Edit comment on ${what}`}
          quote={quoted ? comment.quote : what}
          initial={comment.note}
          save="Save"
          onClose={() => setEditing(false)}
          onSave={(note) => {
            setEditing(false);
            onEdit(note);
            trigger.current?.focus();
          }}
        />
      )}
    </li>
  );
}

/**
 * The note on a comment, in a popover beside `anchor`, what it is on quoted
 * at its top: to add one, or to edit it. Ctrl+Enter saves it.
 */
export function CommentNoteForm({
  anchor,
  label,
  quote,
  initial = '',
  save = 'Add comment',
  onSave,
  onClose,
}: {
  anchor: RefObject<HTMLElement | null>;
  label: string;
  /** What the comment is on: the passage of the conversation, or the range of the diff. */
  quote: string;
  initial?: string;
  /** The save button's label. */
  save?: string;
  onSave: (note: string) => void;
  onClose: () => void;
}) {
  const [note, setNote] = useState(initial);
  const done = () => note.trim() && onSave(note.trim());
  return (
    <Popover anchor={anchor} role="dialog" label={label} className="comment-note" onClose={onClose}>
      <blockquote className="muted ellipsis" title={quote}>
        {quoteSummary(quote)}
      </blockquote>
      <textarea
        data-autofocus
        aria-label="Comment"
        rows={3}
        placeholder="Note for the agent…"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            done();
          }
        }}
      />
      <div className="row">
        <span className="grow" />
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button className="primary" type="button" disabled={!note.trim()} onClick={done}>
          {save}
        </button>
      </div>
    </Popover>
  );
}

/** How long a quote's chip lets it get. */
const QUOTE_CHIP_LENGTH = 40;

/** A quoted passage, as its chip says it: on one line, shortened. */
export function quoteSummary(quote: string): string {
  const line = quote.trim().replace(/\s+/g, ' ');
  return line.length > QUOTE_CHIP_LENGTH ? `${line.slice(0, QUOTE_CHIP_LENGTH - 1).trimEnd()}…` : line;
}

/** A file's name, as shown and sent: a pasted one may have none. */
function nameOf(file: File): string {
  return file.name || 'Pasted file';
}

/** A file attached in the composer, with a key of its own and the name it is shown and sent under: pasted, one no other attachment has. */
export interface AttachedFile {
  key: number;
  file: File;
  name: string;
}

export interface SentDraft {
  text: string;
  files: AttachedFile[];
}

export function joinedFiles(...lists: AttachedFile[][]): AttachedFile[] {
  const taken = new Set<string>();
  return lists.flat().map((entry, key) => {
    const name = unusedName(entry.name, taken);
    taken.add(name);
    return { ...entry, key, name };
  });
}

/** `name`, or if taken, `name` numbered before its extension: `image-2.png`, `image-3.png`… */
function unusedName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 2; ; n++) {
    const numbered = `${stem}-${n}${extension}`;
    if (!taken.has(numbered)) return numbered;
  }
}

/** The file as main takes it, under `name`: by its path, or read whole when it has none, as one pasted. */
async function readAttachment(api: LoomApi, file: File, name: string): Promise<NewAttachment> {
  const named = { name, ...(file.type ? { mimeType: file.type } : {}) };
  const path = api.pathOf?.(file);
  if (path) return { ...named, path };
  return { ...named, data: new Uint8Array(await file.arrayBuffer()) };
}

/** Why the file can't be attached, if it is too big: over MAX_ATTACHMENT_BYTES, or MAX_PASTED_ATTACHMENT_BYTES for one with no path. */
function tooBigToAttach(api: LoomApi, file: File): string | undefined {
  const cap = api.pathOf?.(file) ? MAX_ATTACHMENT_BYTES : MAX_PASTED_ATTACHMENT_BYTES;
  return file.size > cap ? `"${nameOf(file)}" is over ${bytesLabel(cap)}, too big to attach.` : undefined;
}
