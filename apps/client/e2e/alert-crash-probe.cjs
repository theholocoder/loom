const { app, BrowserWindow, WebContentsView } = require('electron');
const mode = process.env.MODE;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
app.whenReady().then(async () => {
  const window = new BrowserWindow();
  const view = new WebContentsView();
  window.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 0, width: 400, height: 300 });
  const contents = view.webContents;
  let waiting = [];
  let leaving = false;
  const answerAll = () => waiting.splice(0).forEach((answer) => answer(false, ''));
  contents.removeAllListeners('-run-dialog');
  contents.on('-run-dialog', (_dialog, answer) => (leaving ? answer(false, '') : waiting.push(answer)));
  contents.on('-cancel-dialogs', () => mode === 'sync' && answerAll());
  contents.on('render-process-gone', () => (mode === 'drop' ? (waiting = []) : answerAll()));
  contents.debugger.attach('1.3');
  for (let round = 0; round < 60; round++) {
    leaving = false;
    contents.loadURL('data:text/html,<script>setTimeout(()=>{for(;;)alert(1)},50)</script>').catch(() => undefined);
    contents.debugger.sendCommand('Page.enable').catch(() => undefined);
    for (let tries = 0; !waiting.length && tries < 300; tries++) await wait(10);
    const gone = new Promise((done) => contents.once('render-process-gone', done));
    const captured = mode.startsWith('captured');
    if (captured) contents.beginFrameSubscription(true, () => undefined);
    if (captured) await wait(round * 5);
    if (mode === 'captured-ended') contents.endFrameSubscription();
    if (mode === 'first') {
      leaving = true;
      answerAll();
    }
    contents.forcefullyCrashRenderer();
    await gone;
    if (mode === 'captured-late') setTimeout(() => contents.endFrameSubscription(), round * 5);
    if (round % 10 === 9) console.log(`${mode}: ${round + 1} rounds`);
  }
  app.exit(0);
});
