import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { LinkedMachine, MachineAccess } from '../../src/shared/machines';
import { FakeMain } from './fake-main';
import { settingsPage } from './settings-page';

afterEach(cleanup);

const off: MachineAccess = { on: false, name: 'laptop', port: 24618, addresses: [], code: null };
const on: MachineAccess = { ...off, on: true, addresses: ['192.168.1.20', '100.64.0.7'] };
const workstation: LinkedMachine = { number: 1, name: 'workstation', address: '192.168.1.30', link: { state: 'connected' }, version: '0.27.0', reachesThis: false };

function openMachines(access: MachineAccess = off, linked: LinkedMachine[] = [], handlers: ConstructorParameters<typeof FakeMain>[1] = {}) {
  const main = new FakeMain({ machines: { access, linked } }, handlers);
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  settingsPage('Machines');
  return main;
}

const card = (name: string) => within(screen.getByRole('region', { name }));
const row = (name: string) => within(screen.getByRole('button', { name: `Remove ${name}` }).closest('tr')!);

describe("Settings' Machines page", () => {
  it('says whom it is for and what a linked machine can do, and shows nothing to connect to while access is off', () => {
    openMachines();
    expect(card('This machine').getByText(/Link your own machines only.*can run commands on this one/)).toBeTruthy();
    expect((card('This machine').getByRole('checkbox', { name: 'Access to this machine' }) as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByRole('button', { name: 'Show a code' })).toBeNull();
    expect(card('Linked machines').getByText('None yet.')).toBeTruthy();
  });

  it('turns access on, and shows the addresses and a code to copy', async () => {
    const main = openMachines();
    fireEvent.click(card('This machine').getByRole('checkbox', { name: 'Access to this machine' }));
    await waitFor(() => expect(main.calls('machines.setAccess')).toEqual([{ on: true }]));
    main.publish('machines', { access: on, linked: [] });
    await screen.findByRole('button', { name: 'Copy address 192.168.1.20' });
    expect(screen.getByRole('button', { name: 'Copy address 100.64.0.7' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show a code' }));
    await waitFor(() => expect(main.calls('machines.newCode')).toHaveLength(1));
    main.publish('machines', { access: { ...on, code: { code: 'ABCD-EFGH-JKMN-PQRS', expiresAt: Date.now() + 60_000 } }, linked: [] });
    await screen.findByRole('button', { name: 'Copy code ABCD-EFGH-JKMN-PQRS' });
    main.publish('machines', { access: { ...on, codeEnded: 'tries' }, linked: [] });
    await screen.findByText('Too many wrong codes were tried.');
    expect(screen.queryByText('ABCD-EFGH-JKMN-PQRS')).toBeNull();
  });

  it('says why the machine takes no links, and offers no code then', () => {
    openMachines({ ...on, problem: 'Another program uses port 24618. Close it, or give Loom another port.' });
    expect(screen.getByRole('alert').textContent).toContain('Another program uses port 24618');
    expect((screen.getByRole('button', { name: 'Show a code' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('changes the port, and refuses one that does not exist', async () => {
    const main = openMachines(on);
    const port = screen.getByRole('textbox', { name: 'Port' });
    fireEvent.change(port, { target: { value: '70000' } });
    fireEvent.blur(port);
    await screen.findByText('A port is a whole number from 1 to 65535.');
    fireEvent.change(port, { target: { value: '4000' } });
    fireEvent.blur(port);
    await waitFor(() => expect(main.calls('machines.setPort')).toEqual([{ port: 4000 }]));
  });

  it('links a machine, with access the other way only when asked', async () => {
    const main = openMachines();
    const form = card('Link a machine');
    const button = form.getByRole('button', { name: 'Link machine' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const other = form.getByRole('checkbox', { name: /Let that machine use this one too. This turns on access to this machine./ }) as HTMLInputElement;
    expect(other.checked).toBe(false);
    fireEvent.change(form.getByRole('textbox', { name: 'Address' }), { target: { value: '192.168.1.30' } });
    fireEvent.change(form.getByRole('textbox', { name: 'One-time code' }), { target: { value: 'ABCD-EFGH-JKMN-PQRS' } });
    fireEvent.click(button);
    await waitFor(() => expect(main.calls('machines.link')).toEqual([{ address: '192.168.1.30', code: 'ABCD-EFGH-JKMN-PQRS', reachesThis: false }]));
    await waitFor(() => expect((form.getByRole('textbox', { name: 'One-time code' }) as HTMLInputElement).value).toBe(''));
  });

  it('keeps what was typed when linking fails, and says why', async () => {
    openMachines(off, [], {
      'machines.link': () => {
        throw new Error('That code is wrong, already used or expired.');
      },
    });
    const form = card('Link a machine');
    fireEvent.change(form.getByRole('textbox', { name: 'Address' }), { target: { value: 'tower' } });
    fireEvent.change(form.getByRole('textbox', { name: 'One-time code' }), { target: { value: 'ABCD' } });
    fireEvent.click(form.getByRole('button', { name: 'Link machine' }));
    await form.findByText(/That code is wrong/);
    expect((form.getByRole('textbox', { name: 'Address' }) as HTMLInputElement).value).toBe('tower');
  });

  it('lists each linked machine with its state and version', () => {
    openMachines(on, [
      workstation,
      { ...workstation, number: 2, name: 'tower', link: { state: 'connecting' }, version: undefined },
      { ...workstation, number: 3, name: 'mac', link: { state: 'offline', since: Date.now() } },
      { ...workstation, number: 9, name: 'asleep', link: { state: 'offline' } },
      { ...workstation, number: 4, name: 'old', link: { state: 'incompatible', update: 'other' } },
      { ...workstation, number: 5, name: 'new', link: { state: 'incompatible', update: 'this' } },
      { ...workstation, number: 6, name: 'tablet', address: null, link: null, reachesThis: true },
      { ...workstation, number: 7, name: 'moved', link: { state: 'offline', since: 0, reason: 'other-machine' } },
      { ...workstation, number: 8, name: 'strict', link: { state: 'offline', since: 0, reason: 'refused' } },
    ]);
    expect(row('workstation').getByText('Connected')).toBeTruthy();
    expect(row('workstation').getByText('0.27.0')).toBeTruthy();
    expect(row('tower').getByText('Connecting')).toBeTruthy();
    expect(row('mac').getByText(/^Offline since/)).toBeTruthy();
    expect(row('asleep').getByText('Offline')).toBeTruthy();
    expect(row('old').getByText('Update Loom on old to use it from here.')).toBeTruthy();
    expect(row('new').getByText('Update Loom on this machine to use new.')).toBeTruthy();
    expect(row('tablet').getByText("This machine can't use it")).toBeTruthy();
    expect(row('tablet').getByText('Can use this machine')).toBeTruthy();
    expect(row('moved').getByText(/Another machine answers at the address of moved/)).toBeTruthy();
    expect(row('strict').getByText(/no longer accepts this machine/)).toBeTruthy();
  });

  it('updates a machine that has an update ready, or is too old', async () => {
    const main = openMachines(off, [
      { ...workstation, update: { state: 'ready', version: '0.28.0', working: 0 } },
      { ...workstation, number: 2, name: 'old', link: { state: 'incompatible', update: 'other' }, update: { state: 'none', working: 0 } },
      { ...workstation, number: 3, name: 'current', update: { state: 'none', working: 0 } },
      { ...workstation, number: 4, name: 'new', link: { state: 'incompatible', update: 'this' }, update: { state: 'none', working: 0 } },
    ], { 'machines.update': () => {} });
    expect(row('workstation').getByText('Loom 0.28.0 is ready to install.')).toBeTruthy();
    expect(row('current').queryByRole('button', { name: /^Update/ })).toBeNull();
    expect(row('new').queryByRole('button', { name: /^Update/ })).toBeNull();
    fireEvent.click(row('workstation').getByRole('button', { name: 'Update workstation' }));
    await waitFor(() => expect(main.calls('machines.update')).toEqual([{ number: 1, working: 0 }]));
    fireEvent.click(row('old').getByRole('button', { name: 'Update old' }));
    await waitFor(() => expect(main.calls('machines.update')).toEqual([{ number: 1, working: 0 }, { number: 2, working: 0 }]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('asks before an update stops Sessions that are working there', async () => {
    const ready = (working: number): LinkedMachine => ({ ...workstation, update: { state: 'ready', version: '0.28.0', working } });
    const main = openMachines(off, [ready(1)], { 'machines.update': () => {} });
    fireEvent.click(screen.getByRole('button', { name: 'Update workstation' }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Update Loom on workstation?' }));
    expect(dialog.getByText(/^1 Session is working there\. /)).toBeTruthy();
    main.publish('machines', { access: off, linked: [ready(2)] });
    await dialog.findByText(/^2 Sessions are working there\. /);
    expect(main.calls('machines.update')).toEqual([]);
    fireEvent.click(dialog.getByRole('button', { name: 'Stop and update' }));
    await waitFor(() => expect(main.calls('machines.update')).toEqual([{ number: 1, working: 2 }]));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('says how an update goes, why it failed, and why a machine can not have one', async () => {
    openMachines(off, [
      { ...workstation, name: 'looking', update: { state: 'checking', working: 0 } },
      { ...workstation, number: 2, name: 'going', update: { state: 'restarting', working: 0 } },
      { ...workstation, number: 3, name: 'stuck', update: { state: 'none', working: 0, problem: 'There is no newer version of Loom to install there yet.' } },
      { ...workstation, number: 4, name: 'packaged', link: { state: 'incompatible', update: 'other' }, update: { state: 'off', cannot: 'package', working: 0 } },
      { ...workstation, number: 5, name: 'built', update: { state: 'off', cannot: 'development', working: 0 } },
      { ...workstation, number: 6, name: 'mac', update: { state: 'off', cannot: 'macos', working: 0 } },
    ]);
    expect(row('looking').getByText('Looking for an update…')).toBeTruthy();
    expect(row('going').getByText('Restarting to update…')).toBeTruthy();
    expect(row('stuck').getByRole('alert').textContent).toContain('There is no newer version of Loom to install there yet.');
    expect(row('packaged').getByText("Installed without Loom's updates. Update it there.")).toBeTruthy();
    expect(row('built').getByText('A development build. Update it there.')).toBeTruthy();
    expect(row('mac').getByText('Loom has no updates on macOS. Update it there.')).toBeTruthy();
    for (const name of ['looking', 'going', 'stuck', 'packaged', 'built', 'mac']) expect(screen.queryByRole('button', { name: `Update ${name}` })).toBeNull();
  });

  it('shows the name and the address as Loom kept them', async () => {
    openMachines(off, [workstation], { 'machines.rename': () => 'tower', 'machines.setAddress': () => '192.168.1.31' });
    const name = screen.getByRole('textbox', { name: 'Name of workstation' }) as HTMLInputElement;
    fireEvent.change(name, { target: { value: '' } });
    fireEvent.blur(name);
    await waitFor(() => expect(name.value).toBe('tower'));
    const address = screen.getByRole('textbox', { name: 'Address of workstation' }) as HTMLInputElement;
    fireEvent.change(address, { target: { value: '192.168.1.31:24618' } });
    fireEvent.blur(address);
    await waitFor(() => expect(address.value).toBe('192.168.1.31'));
  });

  it('renames a machine and corrects its address', async () => {
    const main = openMachines(off, [workstation]);
    const change = (label: string, value: string) => {
      const field = screen.getByRole('textbox', { name: label });
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field);
    };
    change('Name of workstation', 'Big one');
    change('Address of workstation', '192.168.1.31');
    await waitFor(() => expect(main.calls('machines.rename')).toEqual([{ number: 1, name: 'Big one' }]));
    expect(main.calls('machines.setAddress')).toEqual([{ number: 1, address: '192.168.1.31' }]);
  });

  it('removes a machine once confirmed', async () => {
    const main = openMachines(off, [workstation]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove workstation' }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Remove workstation?' }));
    expect(main.calls('machines.remove')).toEqual([]);
    fireEvent.click(dialog.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(main.calls('machines.remove')).toEqual([{ number: 1 }]));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
});

describe('a window a linked machine broke', () => {
  it('offers to remove the machine, then shows again', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const main = new FakeMain({ machines: { access: off, linked: [workstation] }, projects: [{ id: 1 }] as never }, { 'machines.remove': () => {} });
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    expect(screen.getByRole('alert').textContent).toContain("Loom couldn't show this window");

    fireEvent.click(screen.getByRole('button', { name: 'Remove workstation' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(main.calls('machines.remove')).toEqual([{ number: 1 }]));
    main.publish('projects', []);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy();
    quiet.mockRestore();
  });

  it("says why the last machine could not be removed for good while the window can't show", async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const main: FakeMain = new FakeMain(
      { projects: [{ id: 1 }] as never, machines: { access: off, linked: [workstation] } },
      {
        'machines.remove': () => {
          main.publish('machines', { access: off, linked: [] });
          throw new Error('the disk is full');
        },
      },
    );
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove workstation' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('the disk is full')).toBeTruthy();
    quiet.mockRestore();
  });

  it('says nothing of linked machines when there are none', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ApiProvider api={new FakeMain({ projects: [{ id: 1 }] as never })}>
        <App />
      </ApiProvider>,
    );
    expect(screen.getByRole('alert').textContent?.trim()).toBe("Loom couldn't show this windowYour Sessions keep running.Try again");
    quiet.mockRestore();
  });

  it('says why a machine could not be removed for good, even when it was the last one', async () => {
    const main = openMachines(off, [workstation], {
      'machines.remove': () => {
        main.publish('machines', { access: off, linked: [] });
        throw new Error('the disk is full');
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove workstation' }));
    fireEvent.click(within(screen.getByRole('alertdialog', { name: /Remove workstation/ })).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('the disk is full')).toBeTruthy();
  });

  it('says when a connected machine is too old for all of this one, and when one has not come yet', () => {
    openMachines(on, [
      { ...workstation, lacksSome: true },
      { number: 2, name: 'tablet', address: null, link: null, reachesThis: true, notSeenYet: true },
    ]);
    expect(row('workstation').getByText('Connected')).toBeTruthy();
    expect(row('workstation').getByText('Update Loom there to use all of it from here.')).toBeTruthy();
    expect(row('tablet').getByText("It hasn't connected yet. If linking failed there, link it again with a new code, or remove it.")).toBeTruthy();
  });
});
