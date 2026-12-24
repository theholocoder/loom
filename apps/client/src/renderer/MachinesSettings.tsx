import { CircleArrowUp, CircleCheckBig, CircleX, Link, LoaderCircle, TriangleAlert, Unlink } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { DEFAULT_LINK_PORT, isPort, PORT_RULE } from '../shared/machine-address';
import type { CannotUpdate, CodeEnd, LinkedMachine, LinkState, MachineAccess } from '../shared/machines';
import { ErrorAlert, useAction } from './action';
import { useApi, useTopic } from './api';
import { ConfirmDialog } from './ConfirmDialog';
import { CopyText } from './copy';
import { useDates } from './dates';
import { Setting, TextSetting } from './SettingControls';

const CODE_ENDED: Record<CodeEnd, string> = {
  used: 'The code was used.',
  expired: 'The code expired.',
  tries: 'Too many wrong codes were tried.',
};

const CANNOT_UPDATE: Record<CannotUpdate, string> = {
  development: 'it is a development build',
  package: 'it was installed without its own updates',
  macos: 'macOS has no updates from Loom yet',
};

function useAccess(): MachineAccess | undefined {
  return useTopic('machines')?.access;
}

export function MachineNameSetting({ label }: { label: string }) {
  const access = useAccess();
  return <TextSetting label={label} stored={access?.name ?? ''} save={(api, name) => api.invoke('machines.renameThis', { name })} />;
}

export function MachineAccessSetting({ label }: { label: string }) {
  const api = useApi();
  const access = useAccess();
  const { busy, error, run } = useAction();
  return (
    <>
      <input type="checkbox" className="toggle" aria-label={label} checked={access?.on ?? false} disabled={busy || !access} onChange={(event) => void run(() => api.invoke('machines.setAccess', { on: event.target.checked }))} />
      <ErrorAlert error={error ?? access?.problem} />
    </>
  );
}

export function MachineAccessDetails() {
  const access = useAccess();
  if (!access?.on) return null;
  return (
    <>
      <Setting title="Addresses" description="Type one of these on the other machine. Over Tailscale, this machine's Tailscale name works too.">
        {access.addresses.length ? (
          <ul className="address-list" aria-label="Addresses of this machine">
            {access.addresses.map((address) => (
              <li key={address}>
                <span className="tech">
                  <CopyText text={address} what="address">
                    {address}
                  </CopyText>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <span className="muted">This machine isn't on a private network.</span>
        )}
      </Setting>
      <Setting title="One-time code" description="It links one machine, once, and lasts five minutes.">
        <div className="one-time-code">
          <OneTimeCode access={access} />
        </div>
      </Setting>
      <Setting title="Port" description={`Loom listens on port ${DEFAULT_LINK_PORT} unless you give it another. With another port, a Tailscale name needs it too, such as workstation:4000.`}>
        <TextSetting
          label="Port"
          stored={String(access.port)}
          width="90px"
          inputMode="numeric"
          check={(value) => (isPort(Number(value)) ? undefined : PORT_RULE)}
          save={async (api, value) => {
            await api.invoke('machines.setPort', { port: Number(value) });
            return String(Number(value));
          }}
        />
      </Setting>
    </>
  );
}

function OneTimeCode({ access: { code, codeEnded, problem } }: { access: MachineAccess }) {
  const api = useApi();
  const dates = useDates();
  const { busy, error, run } = useAction();
  return (
    <>
      {code && (
        <>
          <span className="tech machine-code">
            <CopyText text={code.code} what="code">
              {code.code}
            </CopyText>
          </span>
          <span className="muted">Until {dates.time(code.expiresAt)}</span>
        </>
      )}
      {!code && codeEnded && <span role="status">{CODE_ENDED[codeEnded]}</span>}
      <button type="button" disabled={busy || problem !== undefined} onClick={() => void run(() => api.invoke('machines.newCode'))}>
        {code || codeEnded ? 'Show a new code' : 'Show a code'}
      </button>
      <ErrorAlert error={error} />
    </>
  );
}

export function LinkMachine() {
  const api = useApi();
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [reachesThis, setReachesThis] = useState(false);
  const { busy, error, run } = useAction();
  const link = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await api.invoke('machines.link', { address, code, reachesThis });
      setAddress('');
      setCode('');
      setReachesThis(false);
    });
  };
  return (
    <form className="link-machine" onSubmit={link}>
      <label>
        Address
        <input className="tech text-setting" value={address} placeholder="192.168.1.20" spellCheck={false} autoComplete="off" onChange={(event) => setAddress(event.target.value)} />
      </label>
      <label>
        One-time code
        <input className="tech text-setting" value={code} placeholder="XXXX-XXXX-XXXX-XXXX" spellCheck={false} autoComplete="off" onChange={(event) => setCode(event.target.value)} />
      </label>
      <label className="check">
        <input type="checkbox" checked={reachesThis} onChange={(event) => setReachesThis(event.target.checked)} />
        Let that machine use this one too. This turns on access to this machine.
      </label>
      <button type="submit" className="primary" disabled={busy || !address.trim() || !code.trim()}>
        <Link className="sm" />
        {busy ? 'Linking…' : 'Link machine'}
      </button>
      <ErrorAlert error={error} />
    </form>
  );
}

export function LinkedMachines() {
  const machines = useTopic('machines');
  const [removing, setRemoving] = useState<LinkedMachine>();
  const [updating, setUpdating] = useState<number>();
  const toUpdate = machines?.linked.find(({ number, update }) => number === updating && update);
  return (
    <>
      {machines?.linked.length ? (
        <div className="table-scroll">
          <table className="data linked-machines" aria-label="Linked machines">
            <thead>
              <tr>
                <th>Machine</th>
                <th>Address</th>
                <th>Status</th>
                <th>Loom version</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {machines.linked.map((machine) => (
                <MachineRow key={machine.number} machine={machine} accessOn={machines.access.on} onRemove={() => setRemoving(machine)} onUpdate={() => setUpdating(machine.number)} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">None yet.</p>
      )}
      {removing && <RemoveMachine machine={removing} onClose={() => setRemoving(undefined)} />}
      {toUpdate && <UpdateMachine machine={toUpdate} onClose={() => setUpdating(undefined)} />}
    </>
  );
}

function MachineRow({ machine, accessOn, onRemove, onUpdate }: { machine: LinkedMachine; accessOn: boolean; onRemove: () => void; onUpdate: () => void }) {
  const { number, name, address, link, version, reachesThis } = machine;
  return (
    <tr>
      <td>
        <TextSetting label={`Name of ${name}`} stored={name} save={(api, value) => api.invoke('machines.rename', { number, name: value })} />
        {reachesThis && <div className="muted">{accessOn ? 'Can use this machine' : 'Can use this machine when access is on'}</div>}
      </td>
      <td>
        {address === null ? (
          <span className="muted">—</span>
        ) : (
          <TextSetting label={`Address of ${name}`} stored={address} save={(api, value) => api.invoke('machines.setAddress', { number, address: value })} />
        )}
      </td>
      <td>{link ? <MachineState link={link} name={name} /> : <span className="muted">This machine can't use it</span>}</td>
      <td>
        {version ? <span className="tech">{version}</span> : <span className="muted">—</span>}
        <MachineUpdateState machine={machine} onAsk={onUpdate} />
      </td>
      <td>
        <button type="button" aria-label={`Remove ${name}`} onClick={onRemove}>
          <Unlink className="sm" />
          Remove
        </button>
      </td>
    </tr>
  );
}

function MachineUpdateState({ machine: { number, name, link, update }, onAsk }: { machine: LinkedMachine; onAsk: () => void }) {
  const api = useApi();
  const { busy, error, run } = useAction();
  const tooOld = link?.state === 'incompatible' && link.update === 'other';
  if (!update || (link?.state === 'incompatible' && !tooOld)) return null;
  if (update.state === 'off') return <div className="muted">{`Loom can't update itself there: ${CANNOT_UPDATE[update.cannot]}. Update it on that machine.`}</div>;
  if (update.state === 'checking') return <div className="muted">Looking for an update…</div>;
  if (update.state === 'restarting') return <div className="muted">Restarting to update…</div>;
  return (
    <>
      {update.state === 'ready' && <div className="muted">{`Loom ${update.version} is ready to install.`}</div>}
      {(update.state === 'ready' || tooOld) && (
        <button type="button" aria-label={`Update ${name}`} disabled={busy} onClick={() => (update.working > 0 ? onAsk() : void run(() => api.invoke('machines.update', { number, working: 0 })))}>
          <CircleArrowUp className="sm" />
          Update
        </button>
      )}
      <ErrorAlert error={error ?? update.problem} />
    </>
  );
}

function UpdateMachine({ machine: { number, name, update }, onClose }: { machine: LinkedMachine; onClose: () => void }) {
  const api = useApi();
  const { busy, error, run } = useAction();
  const working = update?.working ?? 0;
  const agree = () =>
    run(async () => {
      await api.invoke('machines.update', { number, working });
      onClose();
    });
  return (
    <ConfirmDialog
      id="update-machine"
      icon={<CircleArrowUp className="sm" />}
      title={`Update Loom on ${name}?`}
      text={`${workingThere(working)} Loom restarts there to update, which stops the Sessions that work.`}
      error={error}
      onCancel={onClose}
    >
      <button type="button" className="danger" disabled={busy} onClick={() => void agree()}>
        {working === 0 ? 'Update' : 'Stop and update'}
      </button>
    </ConfirmDialog>
  );
}

function workingThere(count: number): string {
  if (count === 0) return 'No Session is working there now.';
  return count === 1 ? '1 Session is working there.' : `${count} Sessions are working there.`;
}

function MachineState({ link, name }: { link: LinkState; name: string }) {
  const dates = useDates();
  switch (link.state) {
    case 'connected':
      return (
        <span className="row st-connected">
          <CircleCheckBig className="sm" />
          <span>Connected</span>
        </span>
      );
    case 'connecting':
      return (
        <span className="row st-starting">
          <span className="spin">
            <LoaderCircle className="sm" />
          </span>
          <span>Connecting</span>
        </span>
      );
    case 'offline':
      return (
        <span className="row st-disconnected">
          <CircleX className="sm" />
          <span>{offlineText(link.reason) ?? (link.since === undefined ? 'Offline' : `Offline since ${dates.full(link.since)}`)}</span>
        </span>
      );
    case 'incompatible':
      return (
        <span className="row st-unresponsive">
          <TriangleAlert className="sm" />
          <span>{link.update === 'this' ? 'Update Loom on this machine' : `Update Loom on ${name}`}</span>
        </span>
      );
  }
}

function offlineText(reason: Extract<LinkState, { state: 'offline' }>['reason']): string | undefined {
  if (reason === 'refused') return 'It no longer accepts this machine. Link it again.';
  if (reason === 'other-machine') return 'Another machine answers at this address. Correct the address.';
  return undefined;
}

function RemoveMachine({ machine: { number, name }, onClose }: { machine: LinkedMachine; onClose: () => void }) {
  const api = useApi();
  const { busy, error, run } = useAction();
  const remove = () =>
    run(async () => {
      await api.invoke('machines.remove', { number });
      onClose();
    });
  return (
    <ConfirmDialog
      id="remove-machine"
      icon={<Unlink className="sm" />}
      title={`Remove ${name}?`}
      text="It is cut off at once: neither machine can use the other from this link. Its Sessions stay on it. To use it again, link it with a new code."
      error={error}
      onCancel={onClose}
    >
      <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
        Remove
      </button>
    </ConfirmDialog>
  );
}
