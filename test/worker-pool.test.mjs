import assert from 'node:assert/strict';
import test from 'node:test';
import {createWorkerPool} from '../js/worker-pool.js';

const MOCK_SETUP = {
  turns: 3,
  deck: [],
  hand: [],
  drinks: [],
};

test('worker-pool: timeout-adopted provisional stage result remains expandable', async () => {
  const workers = [];
  const pool = createWorkerPool({
    createWorker: role => {
      const w = {
        role,
        terminated: false,
        messages: [],
        onmessage: null,
        onerror: null,
        postMessage(msg) {
          this.messages.push(msg);
          if (msg.type === 'expand') {
            assert.equal(this.terminated, false, 'expand target worker must still be alive');
            queueMicrotask(() => {
              this.onmessage?.({
                data: {
                  type: 'expanded',
                  id: msg.id,
                  genId: msg.genId,
                  at: msg.at,
                  tree: {
                    root: 0,
                    key: 7,
                    cut: true,
                    nodes: [{id: 0, end: false, cut: true, key: 7, path: msg.path, act: 'Expanded'}],
                  },
                },
              });
            });
          }
        },
        terminate() {
          this.terminated = true;
        },
      };
      workers.push(w);
      return w;
    },
    isPcMode: () => false,
    getHardware: () => ({hardwareConcurrency: 4, deviceMemory: 8}),
  });

  let finalResult = null;
  let updates = 0;
  const donePromise = new Promise(resolve => {
    pool.startSolve({
      csv: '',
      setup: MOCK_SETUP,
      target: 999_999,
      opts: {criterion: 'max', order: 'dpa', extras: [], maxMs: 120, beyondGoal: true},
      calcSettings: {},
      tecnaiWasmModule: {},
    }, {
      update() { updates++; },
      result(d) {
        finalResult = d.result;
        resolve();
      },
    });
  });

  assert.ok(workers.length >= 2, 'parallel stages should spawn >= 2 workers');
  const winner = workers[1];
  const loser = workers[0];
  const stageMsg = winner.messages.find(m => m.type === 'solveStage');
  assert.ok(stageMsg, 'winner worker should receive solveStage');

  winner.onmessage({
    data: {
      type: 'stageUpdate',
      id: stageMsg.id,
      genId: stageMsg.genId,
      stageId: stageMsg.stageId,
      result: {
        kind: 'provisional',
        status: 'provisional',
        final: false,
        interimTree: true,
        objective: 'beyondGoal',
        best: {p: '0', pNum: 0, ev: '500', evNum: 500, floor: '500', floorNum: 500},
        tree: {
          root: 0,
          key: 0,
          cut: true,
          nodes: [{id: 0, end: true, cut: true, key: 0, path: [0]}],
        },
      },
    },
  });
  assert.equal(updates, 1);

  await donePromise;

  assert.ok(finalResult && finalResult.final === true, 'timeout must emit final adopted provisional result');
  assert.equal(loser.terminated, true, 'non-adopted stage workers must be terminated on timeout');
  assert.equal(winner.terminated, false, 'adopted stage worker must stay alive for expandSolve');
  assert.equal(pool.canExpand(), true, 'canExpand() must remain true after timeout adopts a cut tree');

  const expanded = await new Promise((resolve, reject) => {
    const ok = pool.expandSolve(finalResult.tree.key, [0], d => {
      if (d?.error) reject(new Error(d.error));
      else resolve(d);
    });
    assert.equal(ok, true, 'expandSolve() must return true for adopted timeout tree');
  });
  assert.ok(expanded.tree, 'expandSolve must deliver expanded subtree');
  assert.equal(expanded.tree.nodes[0].act, 'Expanded');
  assert.notEqual(expanded.tree.key, 7, 'expanded tree key must be remapped to a pool key');

  pool.cancelSolve({keepIdle: true});
  assert.equal(winner.terminated, true, 'still-busy preserved worker must be terminated on cancelSolve({keepIdle: true})');
  assert.equal(pool.idleCount, 0, 'busy preserved worker must not leak into idleWorkers');
});

test('worker-pool: pending expandSolve rejects immediately when adopted worker crashes', async () => {
  const workers = [];
  const pool = createWorkerPool({
    createWorker: role => {
      const w = {
        role,
        terminated: false,
        messages: [],
        onmessage: null,
        onerror: null,
        postMessage(msg) {
          this.messages.push(msg);
        },
        terminate() {
          this.terminated = true;
        },
      };
      workers.push(w);
      return w;
    },
    isPcMode: () => false,
    getHardware: () => ({hardwareConcurrency: 4, deviceMemory: 8}),
  });

  let finalResult = null;
  const donePromise = new Promise(resolve => {
    pool.startSolve({
      csv: '',
      setup: MOCK_SETUP,
      target: 999_999,
      opts: {criterion: 'max', order: 'dpa', extras: [], maxMs: 120, beyondGoal: true},
      calcSettings: {},
      tecnaiWasmModule: {},
    }, {
      result(d) {
        finalResult = d.result;
        resolve();
      },
    });
  });

  const winner = workers[1];
  const stageMsg = winner.messages.find(m => m.type === 'solveStage');
  winner.onmessage({
    data: {
      type: 'stageUpdate',
      id: stageMsg.id,
      genId: stageMsg.genId,
      stageId: stageMsg.stageId,
      result: {
        kind: 'provisional',
        status: 'provisional',
        final: false,
        interimTree: true,
        objective: 'beyondGoal',
        best: {p: '0', pNum: 0, ev: '500', evNum: 500, floor: '500', floorNum: 500},
        tree: {root: 0, key: 0, cut: true, nodes: [{id: 0, end: true, cut: true, key: 0, path: [0]}]},
      },
    },
  });

  await donePromise;
  assert.equal(pool.canExpand(), true);

  let expandPayload = null;
  const started = pool.expandSolve(finalResult.tree.key, [0], d => { expandPayload = d; });
  assert.equal(started, true);
  assert.equal(expandPayload, null, 'callback must still be pending before crash');

  winner.onerror?.({message: 'Wasm OOM'});

  assert.ok(
    expandPayload && typeof expandPayload.error === 'string' && expandPayload.error.length > 0,
    'pending expandSolve callback must settle immediately with an error when its worker crashes',
  );
  assert.match(expandPayload.error, /Wasm OOM/);
  assert.equal(winner.terminated, true);
  assert.equal(pool.canExpand(), false, 'canExpand() must become false after the sole expand worker dies');
});
