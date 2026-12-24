# Use several machines

Link Loom on one of your machines to Loom on another, and run Sessions there from the window in front of you. The agent, git and the commands run on the other machine. Link your own machines only: whoever uses a linked machine can run commands on yours.

Install Loom on both machines and keep it open on both.

## Link two machines

1. Check that both machines are on the same private network: your home or office network, or [Tailscale](https://tailscale.com).
2. On the machine that will run the Sessions, open **Settings > Machines** and turn on **Access to this machine**.
3. Click **Show a code**.
4. On the machine you work from, open **Settings > Machines**. Type the address and the code, then click **Link machine**.

The code works once, for five minutes. The link goes one way, unless you tick the box that lets the other machine use this one too. **Remove** cuts it at once.

## Allow Loom through the firewall

The machine you give access to must accept incoming connections on Loom's port: TCP 24618, unless you changed it in **Settings > Machines**.

- **Windows:** when Windows asks about Loom, allow it on private networks only. If you missed the question, open **Windows Security > Firewall & network protection > Allow an app through firewall**.
- **macOS:** when macOS asks, click **Allow**.
- **Linux with ufw:** run `sudo ufw allow from 192.168.1.0/24 to any port 24618 proto tcp`, with your own network's address.

Don't open the port on your router. Loom refuses connections from public addresses.

## Clone a Project on the other machine

A linked machine that doesn't have a Project can clone it. It clones from the Project's `origin`, with its own git sign-in. Loom never sends your git credentials.

Before you clone:

- The Project needs an `origin` over https or ssh.
- git on the other machine must be able to clone it without asking anything. In a terminal there, run `git ls-remote <address of origin>` once. Sign in, or accept the server's key, if it asks.

To clone it, start a new Session on the Project and pick that machine under **Machine**. Loom doesn't know the branches and models there yet, so the Session starts from the default branch with the agent's default model. Write your prompt and send it: it starts once the clone is done. Keep Loom open until then. If the clone fails, Loom shows git's error and keeps your prompt.

The clone goes in the other machine's **Projects folder**, `~/loom/projects` unless you change it there in **Settings > Git**. Loom never clones into a folder that already has files.

git doesn't clone the files it ignores, such as `.env`. Loom lists them, and you tick those to send. `.env` files are ticked to start with. A file you don't tick is never read. The files go in the clone's checkout. As on this machine, a Session in a new worktree gets only those the repository's `.worktreeinclude` names; pick **Checkout** if the first one needs the others.

## Update Loom on the other machine

**Settings > Machines** shows when a linked machine has an update ready, or is too old to work with this one. Click **Update**. Loom restarts there without asking anyone in front of it. If Sessions are working there, Loom says how many and asks you first.

A Loom installed from a package, a development build and Loom on macOS can't update themselves. Update those on the machine itself.

## Open a web app that runs on the other machine

A web app an agent starts on the other machine runs there: `localhost` in your browser is still this machine. Loom doesn't forward it.

1. Make the app listen on the network, not only on `localhost`. Many tools have an option for it: `vite --host`, `next dev -H 0.0.0.0`, `python manage.py runserver 0.0.0.0:8000`.
2. Allow the app's port in the other machine's firewall, for private networks only.
3. In your browser, open the other machine's address with the app's port, such as `http://192.168.1.20:5173`.

Anyone on that network can then open the app. With Tailscale, listen on the machine's Tailscale address instead, so that only your Tailscale network reaches it.
