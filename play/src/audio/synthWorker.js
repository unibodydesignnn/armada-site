// synthWorker.js — renders the sound bank off the main thread (Task.detached in the Swift app).
import { renderBank } from './synth.js';

const bank = renderBank();
const transfer = [];
for (const list of Object.values(bank.oneShots)) for (const s of list) transfer.push(s.buffer);
for (const s of Object.values(bank.loops)) transfer.push(s.buffer);
self.postMessage(bank, transfer);
