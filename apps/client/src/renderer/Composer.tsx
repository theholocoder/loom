import { ArrowUp, Bot, Box, ClipboardPaste, Copy, FileText, Folder, FolderGit2, ListPlus, MessageSquareCode, MessageSquareQuote, Paperclip, Reply, Scissors, Sparkles, Square, SquareSlash, SquareTerminal, User, X, type LucideIcon, SquareDashedMousePointer } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { attachmentFileName, attachmentReference, bytesLabel, diffCommentRange, isConversationComment, isElementComment, isImage, MAX_ATTACHMENT_BYTES, MAX_PASTED_ATTACHMENT_BYTES, type AgentCommand, type ElementComment, type LoomApi, type MessageComment, type NewAttachment, type SkillSource, type SubagentType } from '../shared/api';
import { useApi } from './api';
import { AttachmentChip, AttachmentGallery } from './Attachments';
import { splitDetails } from '../shared/errors';
import { addToContextMenu, copyText } from './ContextMenu';
import { ANSWERED_STEP, useKeptState } from './drafts';
import { Popover, stepIndex } from './Popover';
import { shellQuoted, useCommandHistory } from './command-line';
import { PromptEditor, type PromptHandle } from './PromptEditor';
import type { KnownTokens } from './prompt-tokens';

const MAX_SUGGESTED = 50;

export interface CommandLine {
  history: readonly string[];
  held?: boolean;
  powerShell: boolean;
  run: (command: string) => Promise<boolean>;
}

export interface ComposerDock {
  ref: (root: HTMLElement | null) => void;
  label: string;
  above: ReactNode;
  below: ReactNode;
}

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
  clearKeyKnown = true,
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
  commandLine,
}: {
  agent: string;
  agentPicker?: ReactNode;
  placeholder: string;
  tips?: boolean;
  disabled?: boolean;
  tools?: ReactNode;
  focusRequest?: number;
  onSend: (prompt: string, attachments: NewAttachment[], sent: SentDraft) => Promise<boolean>;
  onDraftChange?: (draft: string) => void;
  canSendEmpty?: boolean;
  held?: boolean;
  canAttach?: boolean;
  dock?: ComposerDock;
  clearKey?: string;
  clearKeyKnown?: boolean;
  queueing?: boolean;
  onStop?: () => void;
  stopLabel?: string;
  queue?: ReactNode;
  remarks?: ReactNode;
  gauge?: ReactNode;
  loadFiles?: () => Promise<string[]>;
  loadSubagentTypes?: LoadSubagentTypes;
  commands?: AgentCommand[];
  refreshCommands?: () => void;
  comments?: MessageComment[];
  onRemoveComment?: (index: number) => void;
  onEditComment?: (index: number, note: string) => void;
  reply?: string;
  onRemoveReply?: () => void;
  onEscape?: () => void;
  onDisabledWithFocus?: () => void;
  draftKey?: string;
  commandLine?: CommandLine;
}) {
  const id = useId();
  const [draft, setDraftState] = useKeptState(draftKey, 'text', '');
  const [caret, setCaret] = useKeptState(draftKey, 'caret', 0);
  const setDraft = (value: string, at = value.length) => {
    setDraftState(value);
    setCaret(at);
  };
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const [commandMode, setCommandMode] = useKeptState(draftKey, 'commandMode', false);
  const typingUserCommand = commandMode && !!commandLine;
  const commandHistory = useCommandHistory(commandLine?.history ?? NO_HISTORY);
  const leaveCommandMode = () => {
    setCommandMode(false);
    commandHistory.leave();
  };
  useEffect(() => {
    onDraftChange?.(typingUserCommand ? '' : draft);
  }, [draft, typingUserCommand]);
  const prompt = useRef<PromptHandle>(null);
  useEffect(() => {
    if (focusRequest) prompt.current?.focus();
  }, [focusRequest]);
  const focused = useRef(false);
  // Before the browser drops the focus of the disabled field to the page, where keys typed would run shortcuts.
  const handOnFocus = useRef(onDisabledWithFocus);
  handOnFocus.current = onDisabledWithFocus;
  useLayoutEffect(() => {
    if (!disabled || !(focused.current || prompt.current?.hasFocus())) return;
    focused.current = false;
    handOnFocus.current?.();
  }, [disabled]);
  const [clearedFor, setClearedFor] = useKeptState(draftKey, ANSWERED_STEP, clearKey);
  const answeredFor = useRef<string>(undefined);
  const latestClearKey = useRef(clearKey);
  latestClearKey.current = clearKey;
  const keptText = useRef<string | undefined>(draft);
  useEffect(() => {
    if (!clearKeyKnown) return;
    const kept = keptText.current;
    keptText.current = undefined;
    if (clearedFor === undefined && clearKey === undefined) return;
    setClearedFor(clearKey);
    if (clearedFor === clearKey) return;
    leaveCommandMode();
    if (answeredFor.current !== undefined && answeredFor.current === clearedFor) answeredFor.current = undefined;
    else setDraft(clearKey === undefined && kept !== undefined && draft.startsWith(kept) ? draft.slice(kept.length) : '');
  }, [clearKey, clearKeyKnown]);
  const [files, setFiles] = useKeptState<AttachedFile[]>(draftKey, 'files', []);
  const nextKey = useRef(files.reduce((next, { key }) => Math.max(next, key + 1), 0));
  const latestFiles = useRef(files);
  latestFiles.current = files;
  const sendingFiles = useRef<AttachedFile[]>([]);
  const attachable = canAttach && !disabled && !typingUserCommand;
  const listed = canAttach && !typingUserCommand ? files : NO_FILES;
  const attached = disabled ? NO_FILES : listed;
  const [sending, setSending] = useState(false);
  const canSend = !disabled && !sending && (typingUserCommand ? !commandLine.held && draft.trim() !== '' : !held && (canSendEmpty || draft.trim() !== '' || attached.length > 0 || comments.length > 0));
  const picker = useRef<HTMLInputElement>(null);
  const api = useApi();
  const [refused, setRefused] = useState<string>();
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

  const menu = useMenu({ draft, caret, commands: typingUserCommand ? NO_COMMANDS : commands, loadFiles, loadSubagentTypes: typingUserCommand ? undefined : loadSubagentTypes });
  const typingCommand = !typingUserCommand && !!commandTyped(draft, caret);
  useEffect(() => {
    if (typingCommand) refreshCommands?.();
  }, [typingCommand]);
  const completing = menu.open?.start;
  const known = useMemo(() => typingUserCommand ? NOTHING_KNOWN : ({ commands, subagents: menu.subagents.map(({ mention }) => mention), paths: menu.paths, attachments: listed.map(({ name }) => name), completing }), [typingUserCommand, commands, menu.subagents, menu.paths, listed, completing]);
  const fullPlaceholder = typingUserCommand ? COMMAND_PLACEHOLDER : withTips(placeholder, {
    userCommands: tips && !!commandLine,
    mentions: tips && !!loadFiles,
    commands: tips && commands.length > 0,
    diffComments: disabled ? 0 : comments.filter((c) => !isConversationComment(c) && !isElementComment(c)).length,
  });

  const runUserCommand = async (run: CommandLine['run']) => {
    const command = draft;
    setSending(true);
    setDraft('');
    leaveCommandMode();
    const started = await run(command).finally(() => setSending(false));
    if (started || latestDraft.current) return;
    setCommandMode(true);
    setDraft(command);
  };
  const send = async (event?: { preventDefault(): void }) => {
    event?.preventDefault();
    if (!canSend) return;
    if (typingUserCommand) return runUserCommand(commandLine.run);
    const sent = { text: draft, files: attached, for: clearKey };
    setSending(true);
    setDraft('');
    if (attachable) setFiles([]);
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
        if (latestClearKey.current === sent.for) {
          let restored = sent.text;
          setDraftState((typed) => (restored = typed && sent.text ? `${sent.text}\n${typed}` : sent.text || typed));
          setCaret(restored.length);
          setFiles((since) => [...sent.files, ...since]);
        }
      }
    }
  };
  const inserted = (option: MenuOption) => {
    if (!('mention' in option)) return `/${option.name}`;
    return typingUserCommand && option.kind !== 'subagent' ? shellQuoted(option.path, commandLine) : option.mention;
  };
  const switchesCommandMode = (event: KeyboardEvent): boolean => {
    if (!commandLine || disabled) return false;
    if (!typingUserCommand) {
      if (event.key !== '!' || draft) return false;
      setCommandMode(true);
      return true;
    }
    if (event.key !== 'Escape' && !(event.key === 'Backspace' && !draft)) return false;
    leaveCommandMode();
    return true;
  };
  const recallsCommand = (event: KeyboardEvent): boolean => {
    if (!typingUserCommand || event.shiftKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return false;
    const older = event.key === 'ArrowUp';
    if ((older ? draft.slice(0, caret) : draft.slice(caret)).includes('\n')) return false;
    const command = commandHistory.recall(older ? 'older' : 'newer', draft);
    if (command !== undefined) setDraft(command);
    return true;
  };
  const pick = (index: number) => {
    const open = menu.open;
    if (!open) return;
    const option = open.options[index];
    if (!option) return;
    const quoted = open.kind === 'mention' ? (QUOTED_MENTION.exec(draft.slice(open.start))?.[0] ?? '') : '';
    const end = Math.max(caret, open.start + quoted.length);
    const rest = /^\S*\s?/.exec(draft.slice(end))![0];
    prompt.current?.replace(open.start, end + rest.length, `${inserted(option)} `);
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
    if (switchesCommandMode(event) || recallsCommand(event)) {
      event.preventDefault();
      return;
    }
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
  const replaceSelection = (text: string) => prompt.current?.replaceSelection(text);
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
      <div
        ref={dock?.ref}
        className={`composer${dock ? ' docked answering' : ''}${typingUserCommand ? ' command-line' : ''}`}
        {...(dock && { role: 'group', 'aria-label': dock.label, tabIndex: -1, 'data-asked': true })}
        onDragOver={(event) => attachable && event.preventDefault()}
        onDrop={onDrop}
      >
        {dock?.above}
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
            {comments.map((comment, index) => isElementComment(comment) ? (
              <ElementChip key={`${index}:${comment.element.tag}`} element={comment.element} onRemove={onRemoveComment && (() => onRemoveComment(index))} />
            ) : (
              <CommentChip
                key={`${index}:${commentTarget(comment)}`}
                comment={comment}
                onRemove={onRemoveComment && (() => onRemoveComment(index))}
                onEdit={onEditComment && ((note) => onEditComment(index, note))}
              />
            ))}
          </ul>
        )}
        {listed.length > 0 && (
          <AttachmentGallery ids={listed.map(({ key }) => String(key))}>
            <ul className="attachments" aria-label="Attachments">
              {listed.map((entry) => (
                <AttachmentChip key={entry.key} id={String(entry.key)} name={entry.name} mimeType={entry.file.type} size={entry.file.size} content={entry.file instanceof File ? entry.file : (entry.file.preview ?? 'unavailable')}>
                  <button className="icon-btn sm" type="button" aria-label={`Remove ${entry.name}`} title="Remove" onClick={() => detach(entry.key)}>
                    <X className="sm" />
                  </button>
                </AttachmentChip>
              ))}
            </ul>
          </AttachmentGallery>
        )}
        <div onContextMenu={onContextMenu}>
          <PromptEditor
            ref={prompt}
            label={typingUserCommand ? 'Command' : 'Prompt'}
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
              if (!disabled) focused.current = false;
              menu.dismiss();
            }}
          />
        </div>
        {dock?.below}
        {!dock && <div className="ctoolbar">
          {canAttach && !typingUserCommand && (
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
            {typingUserCommand ? <SquareTerminal /> : queueing ? <ListPlus /> : <ArrowUp />}
            {typingUserCommand ? 'Run' : queueing ? 'Queue' : 'Send'}
          </button>
        </div>}
      </div>
    </form>
  );
}

function withTips(placeholder: string, { mentions, commands, userCommands, diffComments }: { mentions: boolean; commands: boolean; userCommands: boolean; diffComments: number }): string {
  const keys = [mentions && '@ to mention a file or Subagent', commands && '/ for commands', userCommands && '! to run a command'].filter(Boolean).join(', ');
  const comments = diffComments && `Your ${diffComments} diff ${diffComments === 1 ? 'comment goes' : 'comments go'} with it.`;
  return [placeholder, keys && (comments ? `${keys}.` : keys), comments].filter(Boolean).join(' ');
}

type LoadSubagentTypes = (fresh: boolean) => Promise<SubagentType[]>;

const NO_SUBAGENTS: SubagentType[] = [];
const NO_COMMANDS: AgentCommand[] = [];
const NO_FILES: AttachedFile[] = [];
const NO_HISTORY: string[] = [];
const NOTHING_KNOWN: KnownTokens = { commands: [], subagents: [], paths: [], attachments: [] };
const COMMAND_PLACEHOLDER = 'Run a command in the working copy… Esc to go back to your message';

const QUOTED_MENTION = /^@"\S+ \(\S+\)"/;

type MentionOption = { kind: 'subagent'; mention: string; type: SubagentType } | { kind: 'file' | 'folder'; mention: string; path: string };

type MenuOption = AgentCommand | MentionOption;

function keyOf(option: MenuOption): string {
  return 'mention' in option ? `${option.kind} ${option.mention}` : option.name;
}

type OpenMenu =
  | { kind: 'command'; options: AgentCommand[]; active: number; start: number }
  | { kind: 'mention'; options: MentionOption[]; active: number; start: number; loading: boolean; error?: string };

function useMenu({ draft, caret, commands, loadFiles, loadSubagentTypes }: { draft: string; caret: number; commands: AgentCommand[]; loadFiles?: () => Promise<string[]>; loadSubagentTypes?: LoadSubagentTypes }): {
  open: OpenMenu | undefined;
  subagents: SubagentType[];
  paths: string[];
  setActive: (index: number) => void;
  dismiss: () => void;
} {
  const command = commands.length ? commandTyped(draft, caret) : undefined;
  const mention = !command && loadFiles ? /(^|\s)@([^\s@]*)$/.exec(draft.slice(0, caret)) : null;
  const mentionStart = mention ? caret - mention[2]!.length - 1 : -1;
  const trigger = command ? `command:${command.start}` : mention ? `mention:${mentionStart}` : undefined;
  const [dismissed, setDismissed] = useState<string>();
  const [activeKey, setActiveKey] = useState<string>();
  const [files, setFiles] = useState<{ list?: string[]; loading: boolean; error?: string }>({ loading: false });
  const [subagentTypes, setSubagentTypes] = useState<{ list?: SubagentType[]; loading: boolean }>({ loading: false });
  const lastSubagents = useRef(NO_SUBAGENTS);
  if (subagentTypes.list) lastSubagents.current = subagentTypes.list;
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
        ...matchSubagentTypes((loadSubagentTypes && subagentTypes.list) ?? [], query).map((type) => ({ kind: 'subagent' as const, mention: type.mention, type })),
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

function commandTyped(draft: string, caret: number): { start: number; query: string } | undefined {
  const whole = /^\/(\S*)$/.exec(draft);
  if (whole) return { start: 0, query: whole[1]! };
  const word = /\s\/([^\s/]*)$/.exec(draft.slice(0, caret));
  return word ? { start: caret - word[1]!.length - 1, query: word[1]! } : undefined;
}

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

function withFolders(files: string[]): string[] {
  const folders = new Set<string>();
  for (const file of files) {
    for (let slash = file.indexOf('/'); slash !== -1; slash = file.indexOf('/', slash + 1)) folders.add(file.slice(0, slash + 1));
  }
  return [...files, ...[...folders].sort()];
}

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

const SOURCES: Record<SkillSource, { label: string; icon: LucideIcon; title: string }> = {
  project: { label: 'Project', icon: FolderGit2, title: "In the Project's checkout" },
  personal: { label: 'Personal', icon: User, title: 'Your own, for every Project' },
  'built-in': { label: 'Built-in', icon: Box, title: "The agent's own" },
};

function SourceChip({ source }: { source: SkillSource }) {
  const { label, icon: Icon, title } = SOURCES[source];
  return (
    <span className="chip" title={title}>
      <Icon className="sm" aria-hidden />
      {label}
    </span>
  );
}

async function clipboardImages(): Promise<File[]> {
  if (typeof navigator.clipboard.read !== 'function') return [];
  const items = await navigator.clipboard.read();
  const images = items.flatMap((item) => {
    const type = item.types.find(isImage);
    return type ? [{ item, type }] : [];
  });
  return Promise.all(images.map(async ({ item, type }) => new File([await item.getType(type)], `image.${type.slice('image/'.length).split('+')[0]}`, { type })));
}

function commentTarget(comment: MessageComment): string {
  if (isElementComment(comment)) return comment.element.tag;
  return isConversationComment(comment) ? `“${quoteSummary(comment.quote)}”` : diffCommentRange(comment);
}

function ElementChip({ element: { tag, page, selector }, onRemove }: ElementComment & { onRemove?: () => void }) {
  return (
    <li className="chip comment-chip">
      <span className="chip-edit" title={`${page}\n${selector}`}>
        <SquareDashedMousePointer className="sm" />
        <span className="tech what ellipsis">{tag}</span>
      </span>
      {onRemove && (
        <button className="icon-btn sm" type="button" aria-label={`Remove the picked element ${tag}`} title="Remove" onClick={onRemove}>
          <X className="sm" />
        </button>
      )}
    </li>
  );
}

function CommentChip({ comment, onRemove, onEdit }: { comment: Exclude<MessageComment, ElementComment>; onRemove?: () => void; onEdit?: (note: string) => void }) {
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const quoted = isConversationComment(comment);
  const what = commentTarget(comment);
  const Icon = quoted ? MessageSquareQuote : MessageSquareCode;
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
  quote: string;
  initial?: string;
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

const QUOTE_CHIP_LENGTH = 40;

export function quoteSummary(quote: string): string {
  const line = quote.trim().replace(/\s+/g, ' ');
  return line.length > QUOTE_CHIP_LENGTH ? `${line.slice(0, QUOTE_CHIP_LENGTH - 1).trimEnd()}…` : line;
}

function nameOf(file: File): string {
  return file.name || 'Pasted file';
}

export interface KeptFile {
  path: string;
  type: string;
  size: number;
  preview?: Blob;
}

export interface AttachedFile {
  key: number;
  file: File | KeptFile;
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

function unusedName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 2; ; n++) {
    const numbered = `${stem}-${n}${extension}`;
    if (!taken.has(numbered)) return numbered;
  }
}

async function readAttachment(api: LoomApi, file: File | KeptFile, name: string): Promise<NewAttachment> {
  const named = { name, ...(file.type ? { mimeType: file.type } : {}) };
  if (!(file instanceof File)) return { ...named, path: file.path };
  const path = api.pathOf?.(file);
  if (path) return { ...named, path };
  return { ...named, data: new Uint8Array(await file.arrayBuffer()) };
}

function tooBigToAttach(api: LoomApi, file: File): string | undefined {
  const cap = api.pathOf?.(file) ? MAX_ATTACHMENT_BYTES : MAX_PASTED_ATTACHMENT_BYTES;
  return file.size > cap ? `"${nameOf(file)}" is over ${bytesLabel(cap)}, too big to attach.` : undefined;
}
