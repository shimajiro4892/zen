// zen.js の局所試験。cmux の SidebarRuntime.js と zen.js を node で動かし、
// 本体の受け口（__host_*）を偽物にして、クリックの列を流し込む。
// 使い方: node tools/test-sidebar.js <SidebarRuntime.js> sidebar/zen.js
// SidebarRuntime.js は cmux のソース（manaflow-ai/cmux）の
// Packages/macOS/CmuxSwiftRenderUI/Sources/CmuxSwiftRenderUI/Resources/SidebarRuntime.js。
// 使っている cmux と同じ版のものを使う
const fs = require("fs");
const vm = require("vm");
const [runtimePath, zenPath] = process.argv.slice(2);

function makeEnv() {
  const nodes = new Map(); // id -> {type, props, children}
  const actions = [];
  let clock = 1_800_000_000_000;
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(clock); else super(...a); }
    static now() { return clock; }
  }
  const ctx = {
    console,
    Date: FakeDate,
    __host_applyOps(json) {
      for (const op of JSON.parse(json)) {
        if (op.op === "create") nodes.set(op.id, { id: op.id, type: op.type, props: {}, children: [] });
        else if (op.op === "update") { const n = nodes.get(op.id); if (n) n.props[op.key] = op.value; }
        else if (op.op === "children") { const n = nodes.get(op.id); if (n) n.children = op.children; }
        else if (op.op === "append") { const n = nodes.get(op.id); if (n) n.children.push(op.child); }
        else if (op.op === "remove") nodes.delete(op.id);
        else if (op.op === "root") ctx.__root = op.id;
      }
    },
    __host_action(json) { actions.push(JSON.parse(json)); },
    __host_log() {},
    __host_clipboardWrite() { return true; },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(runtimePath, "utf8"), ctx);
  vm.runInContext(fs.readFileSync(zenPath, "utf8"), ctx);
  const env = {
    nodes, actions, ctx,
    advance(ms) { clock += ms; },
    setData(key, v) { ctx.__setData(key, JSON.stringify(v)); },
    dispatch(id, ev, payload) { ctx.__dispatch(id, ev, payload ? JSON.stringify(payload) : ""); },
    // root から辿れるノードだけを対象にする（remove 済みは除く）
    reachable() {
      const out = [];
      const walk = (id) => { const n = nodes.get(id); if (!n) return; out.push(n); n.children.forEach(walk); };
      walk(ctx.__root);
      return out;
    },
    texts(n) {
      const out = [];
      const walk = (id) => { const c = nodes.get(id); if (!c) return; if (c.props.text != null) out.push(String(c.props.text)); c.children.forEach(walk); };
      walk(n.id);
      return out.join(" ");
    },
    // 指定の文字を含む、いちばん内側の tappable ノード
    tappableWith(text) {
      const cands = env.reachable().filter((n) => n.props.tappable && env.texts(n).includes(text) && n.type !== "contextMenu");
      return cands.sort((a, b) => env.texts(a).length - env.texts(b).length)[0];
    },
    textfields() { return env.reachable().filter((n) => n.type === "textfield" && n.props.autofocus !== false); },
    cmuxCalls(method) { return actions.filter((a) => a.kind === "cmux" && (!method || a.method === method)); },
  };
  return env;
}

function data(epoch, focusedTab) {
  return [{
    id: "W1", title: "ワークスペースA", selected: true, pinned: false, unread: 0, directory: "/tmp/a",
    tabs: [
      { id: "P1", surfaceId: "S1", title: "セッション一", focused: focusedTab === "P1", pinned: false, hasUnread: false },
      { id: "P2", surfaceId: "S2", title: "セッション二", focused: focusedTab === "P2", pinned: false, hasUnread: false },
    ],
  }];
}

let failed = 0;
const check = (name, cond, detail) => {
  console.log((cond ? "合格 " : "不合格 ") + name + (cond ? "" : "  … " + (detail ?? "")));
  if (!cond) failed++;
};

function boot() {
  const env = makeEnv();
  env.setData("clock", { epoch: 1_800_000_000 });
  env.setData("groups", []);
  env.setData("workspaces", data(1_800_000_000, "P1"));
  return env;
}

// 1. 開いている行を 155ms 間隔で 2 回押す → 入力欄が出る。移動の指示は送らない
{
  const env = boot();
  const row = env.tappableWith("セッション一");
  check("1-準備 開いている行が見つかる", !!row);
  env.dispatch(row.id, "tap", {}); env.advance(155);
  env.dispatch(env.tappableWith("セッション一").id, "tap", {});
  check("1 開いている行のダブルクリックで入力欄が出る", env.textfields().length === 1, "入力欄の数=" + env.textfields().length);
  check("1 移動の指示を送らない", env.cmuxCalls("workspace.select").length === 0 && env.cmuxCalls("surface.focus").length === 0,
    JSON.stringify(env.cmuxCalls()));
  // 確定 → tab.action rename
  const tf = env.textfields()[0];
  env.dispatch(tf.id, "submit", { text: "新しい名前" });
  const ren = env.cmuxCalls("tab.action").find((a) => a.params.action === "rename");
  check("1 確定で tab.action rename を送る", !!ren && ren.params.title === "新しい名前" && ren.params.surface_id === "S1", JSON.stringify(env.cmuxCalls("tab.action")));
  check("1 確定で入力欄が閉じる", env.textfields().length === 0);
}

// 2. 開いていない行のダブルクリック → 1 回目で移動、2 回目で入力欄（移動は 1 回だけ）
{
  const env = boot();
  env.dispatch(env.tappableWith("セッション二").id, "tap", {}); env.advance(160);
  env.dispatch(env.tappableWith("セッション二").id, "tap", {});
  check("2 開いていない行のダブルクリックで入力欄が出る", env.textfields().length === 1);
  check("2 移動の指示は 1 回だけ", env.cmuxCalls("workspace.select").length === 1 && env.cmuxCalls("surface.focus").length === 1,
    JSON.stringify(env.cmuxCalls()));
}

// 3. 600ms 空けた 2 回のクリックはダブルクリックにしない
{
  const env = boot();
  env.dispatch(env.tappableWith("セッション二").id, "tap", {}); env.advance(600);
  env.dispatch(env.tappableWith("セッション二").id, "tap", {});
  check("3 間隔 600ms ではダブルクリックにしない", env.textfields().length === 0);
}

// 4. 違う行を続けて押してもダブルクリックにしない
{
  const env = boot();
  env.dispatch(env.tappableWith("セッション一").id, "tap", {}); env.advance(100);
  env.dispatch(env.tappableWith("セッション二").id, "tap", {});
  check("4 違う行の連続クリックはダブルクリックにしない", env.textfields().length === 0);
}

// 5. ダブルクリックのあとの 3 回目は新しいクリックとして扱う（516ms 後の次のダブルクリックも成立）
{
  const env = boot();
  const t = () => env.dispatch(env.tappableWith("セッション一").id, "tap", {});
  t(); env.advance(155); t();
  check("5-1 1 回目のダブルクリックで入力欄", env.textfields().length === 1);
  env.dispatch(env.textfields()[0].id, "cancel", {});
  check("5-1 Esc で入力欄が閉じる", env.textfields().length === 0);
  env.advance(516); t(); env.advance(159); t();
  check("5-2 続けての 2 回目のダブルクリックでも入力欄", env.textfields().length === 1);
}

// 6. フォルダ表示の見出しのダブルクリック → ワークスペース名の入力欄 → workspace.action rename
{
  const env = boot();
  const sw = env.reachable().find((n) => n.type === "image" && n.props.systemName === "folder" && n.props.tappable);
  check("6-準備 切り替えの絵が見つかる", !!sw);
  env.dispatch(sw.id, "tap", {}); env.advance(1000);
  const head = () => env.tappableWith("ワークスペースA");
  check("6-準備 フォルダの見出しが見つかる", !!head());
  env.dispatch(head().id, "tap", {}); env.advance(150);
  env.dispatch(head().id, "tap", {});
  check("6 見出しのダブルクリックで入力欄が出る", env.textfields().length === 1);
  env.dispatch(env.textfields()[0].id, "submit", { text: "新しいワークスペース名" });
  const ren = env.cmuxCalls("workspace.action").find((a) => a.params.action === "rename");
  check("6 確定で workspace.action rename を送る", !!ren && ren.params.title === "新しいワークスペース名", JSON.stringify(env.cmuxCalls("workspace.action")));
}

console.log(failed ? "\n不合格 " + failed + " 件" : "\nすべて合格");
process.exit(failed ? 1 : 0);
