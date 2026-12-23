const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
process.on('message', async ({ id, code }) => {
  const electron = require('electron');
  const proto = globalThis.browserPrototype;
  const win = proto?.win;
  const loom = (script) => win.webContents.executeJavaScript(`(async () => { ${script} })()`, true);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    const result = await new AsyncFunction('electron', 'win', 'proto', 'loom', 'wait', 'require', code)(electron, win, proto, loom, wait, require);
    process.send({ id, result: result === undefined ? null : JSON.parse(JSON.stringify(result)) });
  } catch (error) {
    process.send({ id, error: String(error?.stack ?? error) });
  }
});
