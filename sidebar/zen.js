// zen — 静かで軽いサイドバー。
//
// 機能は T3 Code のサイドバーにならう。
//   - 受信箱：セッションを状態で並べる（固定 → 要対応 → 作業中 → 待機）
//   - フォルダ：ワークスペースごとにまとめる（右上のボタンで切り替え）
//   - 検索、新しいワークスペース・セッション、名前の変更、固定、右クリックのメニュー
//
// デザインの考え方（README の参考文献を参照）
//   - 強い色は 1 つだけ。朱は「入力待ち」にしか使わない。ほかは墨の濃淡で示す
//   - 説明せず指し示す。状態は右端の 1 か所に、記号と短い言葉で置く
//   - 余白は段階的に詰める（区切り 14 ＞ 行 2 ＞ 行の中 2）。文字の左端は 1 本の線にそろえる
//   - 動きを入れない（点滅・回転・流れる文字なし）
//
// 速さのための決まりごと
//   - 毎秒進む時計（data.clock）を、行の表示から直接読まない。時刻は「分」が変わったときだけ更新する
//   - 表示に使う値は model() で 1 回だけ組み立てる。中身が前と同じ行は同じオブジェクトを返し、
//     その行の再描画を起こさない
//   - 長いリストは区切ってから描く（待機は 10 件ずつ、フォルダは 6 件まで）
//
// 使い方: cmux sidebar select zen
// 見た目を確かめたいときは DEMO を true にすると、架空のデータで表示する。

const DEMO = false;

// ---------- 色 ----------
// 文字は cmux の "primary"（明暗どちらのテーマでも読める色）を、濃さを変えて使う。
// 地はサイドバー既定の地（端末の背景に合わせたもの）をそのまま使い、塗らない
const INK = "primary";
const SHU = "#b8442c";            // 唯一の強い色。白文字を載せて 5.4:1
const WHITE = "#ffffff";
const HOVER = "#7f7f7f14";        // 指を置いたとき
const ACTIVE = "#7f7f7f26";       // いま開いているセッション
const SOFT = 0.68;                // 補足の文字（明暗どちらの地でも 5:1 以上になる濃さ）
const RECEDE = 0.74;              // 作業中の題名は一段引く（T3 Code と同じ考え方。ライトで 5.6:1）

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
const SETTLED_PAGE = 10;          // 待機は最初にこの件数だけ出す
const SETTLED_MORE = 25;          // 「さらに表示」で増やす件数
const FOLDER_PREVIEW = 6;         // フォルダの中に出す件数

// ---------- 時刻（分単位） ----------
const epoch = () => data.clock()?.epoch ?? 0;
// 分が変わったときだけ値が変わる。これに依存する表示は 1 分に 1 回しか動かない
const minute = computed(() => Math.floor(epoch() / 60));
const pad = (n) => String(n).padStart(2, "0");

function dateLine() {
  const d = new Date(minute() * 60000);
  return (d.getMonth() + 1) + "月" + d.getDate() + "日（" + WEEK[d.getDay()] + "）  "
    + pad(d.getHours()) + ":" + pad(d.getMinutes());
}

// 経過時間は短く書く（T3 Code の now / 5m / 3h / 2d にならう）
function ago(at, nowMin) {
  if (!at) return "";
  const m = Math.max(0, nowMin - Math.floor(at / 60));
  if (m < 1) return "今";
  if (m < 60) return m + "分";
  if (m < 60 * 24) return Math.floor(m / 60) + "時間";
  return Math.floor(m / 1440) + "日";
}

// ---------- 操作の状態（すべてこのサイドバーの中だけで持つ） ----------
const [mode, setMode] = signal("inbox");              // "inbox" | "folders"
const [query, setQuery] = signal("");
const [settledLimit, setSettledLimit] = signal(SETTLED_PAGE);
const [closed, setClosed] = signal({});               // 畳んだ区切り・フォルダ { key: true }
const [editing, setEditing] = signal(null);           // 名前を変えている行の key
const toggle = (key) => setClosed({ ...closed(), [key]: !closed()[key] });

// 診断：クリックや名前の変更がどこまで進んだかを、サイドバーの一番下に出す。調べるときだけ true にする
const DIAG = false;
const [diag, setDiag] = signal("");
// 画面には直前の 4 件を「›」でつないで出す。診断の行を押すと、直前の 30 件をコピーする
const diagLog = [];
let lastClickAt = 0;
// クリックの間隔（ミリ秒）。JS がクリックを受け取った時刻の差なので、cmux の処理が詰まると広がる
const clickGap = () => { const t = Date.now(); const d = lastClickAt ? t - lastClickAt : 0; lastClickAt = t; return d; };
const note = (s) => {
  if (!DIAG) return;
  diagLog.push(s);
  if (diagLog.length > 30) diagLog.shift();
  setDiag(diagLog.slice(-4).join(" › "));
};
const copyDiag = () => clipboard.write("zen 診断\n" + diagLog.join("\n"));

// クリックした瞬間に選択表示を移す。cmux のデータは 1 秒ほど遅れて届くので、
// 追いつくまで（最長 3 秒）はこちらの値を使う
let pending = null;
const [pendingTick, setPendingTick] = signal(0);
function markPending(wsId, tabId) {
  pending = { wsId, tabId, at: epoch() };
  setPendingTick(pendingTick() + 1);
}

// 名前を変えた直後も、データが追いつくまでこちらの名前を出す
const renamed = new Map();
const [renameTick, setRenameTick] = signal(0);
function setRenamed(key, title) {
  renamed.set(key, title);
  setRenameTick(renameTick() + 1);
}
// データの名前が新しい名前に追いついたら、こちらの名前は捨てる
function overrideTitle(key, actual) {
  if (!renamed.has(key)) return actual;
  if (renamed.get(key) === actual) { renamed.delete(key); return actual; }
  return renamed.get(key);
}

// ---------- 架空のデータ（DEMO 用） ----------
function sample() {
  const at = epoch();
  const tab = (id, title, opts = {}) => ({
    id, surfaceId: id, title, focused: false, pinned: false, hasUnread: false,
    latestAt: at - (opts.ago ?? 0) * 60, ...opts,
  });
  const agent = (panelId, status, since) => ({ id: "ag-" + panelId, panelId, status, sinceEpoch: at - since * 60 });
  return [
    { id: "a", title: "検査アプリ", selected: true, pinned: false, directory: "~/src/inspection-app",
      branch: "feature/report-export", dirty: true,
      tabs: [tab("a1", "帳票の PDF 出力", { focused: true }), tab("a2", "単体テストの修正", { ago: 4 }), tab("a3", "zsh", { ago: 30 })],
      agents: [agent("a1", "working", 12), agent("a2", "needs_input", 4)] },
    { id: "b", title: "社内ドキュメント", selected: false, pinned: false, directory: "~/docs/handbook", branch: "main",
      tabs: [tab("b1", "オンボーディング資料の見直し", { ago: 52, hasUnread: true })], agents: [agent("b1", "idle", 52)] },
    { id: "c", title: "ブログ", selected: false, pinned: false, directory: "~/src/blog", branch: "draft/zen",
      tabs: [tab("c1", "記事の構成を考える", { ago: 3, pinned: true })], agents: [agent("c1", "working", 3)] },
    { id: "d", title: "terminal", selected: false, pinned: false, directory: "~",
      tabs: [tab("d1", "zsh", { ago: 180 }), tab("d2", "htop", { ago: 60 * 26 })] },
  ];
}

// ---------- 表示用の値をまとめて作る ----------
// エージェントがタブ名の先頭に付ける記号（✳ ◐ ⠋ など）を外す
const plainTitle = (s) => String(s ?? "").replace(/^[^\p{L}\p{N}~(（「]+/u, "").trim();
const shortDir = (p) => {
  const s = String(p ?? "").replace(/\/+$/, "").replace(/^\/Users\/[^/]+/, "~");
  const parts = s.split("/");
  return parts.length > 3 ? "…/" + parts.slice(-2).join("/") : s;
};

// 同じ key で中身が同じなら、前回と同じオブジェクトを返す（行の再描画を防ぐ）
// 使われなくなった key は、リストを作り直すたびに捨てる（sweep）
let memo = new Map();
let nextMemo = new Map();
function keep(key, obj) {
  const sig = JSON.stringify(obj);
  const prev = memo.get(key);
  const hit = prev && prev.sig === sig ? prev : { sig, obj };
  nextMemo.set(key, hit);
  return hit.obj;
}
function sweep(list) {
  memo = nextMemo;
  nextMemo = new Map();
  return list;
}

// 状態の強さ。小さいほど上に出す
// done: 通知が未読（エージェントが終わった）、unread: このサイドバーで「未読にする」を選んだ
const RANK = { input: 0, done: 1, unread: 1, working: 2, idle: 3 };

// 「未読にする」の印は、サイドバーのデータに出ない（tabs[].hasUnread は通知の未読だけを表し、
// cmux の manualUnreadPanelIds を含まない。出るのはワークスペースの unread の数だけ）。
// そこで、このサイドバーで付けた印はこちらで覚えておく。ワークスペースの unread が 0 に
// なったら（ターミナルを操作した、別の場所で既読にした）、cmux 側で消えたので捨てる
// tabId → 印を付けた時刻。cmux のデータは 1 秒ほど遅れるので、付けてから 3 秒は捨てない
const marked = new Map();
const [markTick, setMarkTick] = signal(0);
const bumpMarks = () => setMarkTick(markTick() + 1);

// タブに対応するエージェントを選ぶ。cmux は新しい順に渡し、同じタブで何度も起動すると
// 終わった古い記録も残る。同じタブに複数あれば、もっとも強い状態のものを採る
const AGENT_RANK = { needs_input: 0, working: 1, idle: 2, ended: 3 };
function pickAgents(list) {
  const byPanel = new Map();
  const bySurface = new Map();
  const better = (a, b) => !b || (AGENT_RANK[a.status] ?? 9) < (AGENT_RANK[b.status] ?? 9);
  for (const a of list ?? []) {
    if (a.panelId && better(a, byPanel.get(a.panelId))) byPanel.set(a.panelId, a);
    if (a.surfaceId && better(a, bySurface.get(a.surfaceId))) bySurface.set(a.surfaceId, a);
  }
  return (t) => byPanel.get(t.id) ?? (t.surfaceId ? bySurface.get(t.surfaceId) : undefined);
}

const model = computed(() => {
  pendingTick();
  renameTick();
  markTick();
  const ws = DEMO ? sample() : (data.workspaces() ?? []);
  const nowMin = minute();
  const selectedId = ws.find((w) => w.selected)?.id;

  // 選択表示の先回りは、データが追いつくか 3 秒たったらやめる
  if (pending) {
    const w = ws.find((x) => x.id === pending.wsId);
    const t = (w?.tabs ?? []).find((x) => x.id === pending.tabId);
    if ((w?.selected && (!pending.tabId || t?.focused)) || epoch() - pending.at > 3) pending = null;
  }

  const sessions = [];
  const folders = [];
  for (const w of ws) {
    const agentsOf = pickAgents(w.agents);
    if (!(w.unread > 0)) {
      for (const t of w.tabs ?? []) {
        if (marked.has(t.id) && epoch() - marked.get(t.id) > 3) marked.delete(t.id);
      }
    }
    const wsTitle = overrideTitle("w:" + w.id, w.title ?? "");
    const rows = [];
    for (const t of w.tabs ?? []) {
      const a = agentsOf(t);
      const state = a?.status === "needs_input" ? "input"
        : a?.status === "working" ? "working"
        : t.hasUnread ? "done"
        : marked.has(t.id) ? "unread" : "idle";
      const focused = pending
        ? pending.wsId === w.id && pending.tabId === t.id
        : !!(w.id === selectedId && t.focused);
      const raw = plainTitle(t.title);
      const at = t.latestAt ?? a?.lastActivityAt ?? 0;
      rows.push({
        tabId: t.id, wsId: w.id, surfaceId: t.surfaceId ?? null,
        title: overrideTitle("t:" + t.id, raw || plainTitle(a?.title) || "（無題）"),
        wsTitle, branch: t.branch ?? w.branch ?? "", dir: t.directory ?? w.directory ?? "",
        state, rank: RANK[state], pinned: !!t.pinned, focused,
        at, since: a?.sinceEpoch ?? 0,
        // 右端に出す言葉。作業中は経過分、それ以外は最後に指示してからの時間
        time: state === "working" && a?.sinceEpoch ? ago(a.sinceEpoch, nowMin) : ago(at, nowMin),
      });
    }
    sessions.push(...rows);
    folders.push({
      id: w.id, title: wsTitle, pinned: !!w.pinned, selected: pending ? pending.wsId === w.id : !!w.selected,
      dir: w.directory ?? "", group: w.group ?? null, rows,
      // ワークスペースに未読があるのに、どの行にも出ていない（cmux の別の場所で付いた印）
      hiddenUnread: w.unread > 0 && !rows.some((r) => r.state === "done" || r.state === "unread"),
    });
  }
  return { sessions, folders, groups: DEMO ? [] : (data.groups() ?? []) };
});

const matches = (r, q) => !q
  || r.title.toLowerCase().includes(q)
  || r.wsTitle.toLowerCase().includes(q)
  || r.branch.toLowerCase().includes(q);

// 1 本の平らなリストにする。key には行の種類を含める（種類ごとに組み方が違うため）
const entries = computed(() => {
  const m = model();
  const q = query().trim().toLowerCase();
  const shut = closed();
  const ed = editing();
  const out = [];
  const row = (kind, r) => {
    const key = kind + ":" + r.tabId;
    out.push(keep(key + (ed === "t:" + r.tabId ? ":edit" : ""),
      { key: key + (ed === "t:" + r.tabId ? ":edit" : ""), kind: ed === "t:" + r.tabId ? "edit" : kind, ...r }));
  };
  const section = (id, label, count, collapsible) => {
    out.push(keep("s:" + id, { key: "s:" + id, kind: "section", id, label, count, collapsible, collapsed: !!shut["s:" + id] }));
    return !shut["s:" + id];
  };
  // 区切りの間。区切り（14）＞ フォルダの間（8）＞ 行の間（2）と段階的に詰める
  const gap = (id, size = 10) => out.push(keep("g:" + id, { key: "g:" + id, kind: "gap", size }));

  if (mode() === "inbox") {
    const list = m.sessions.filter((r) => matches(r, q));
    const byRecent = (a, b) => b.at - a.at;
    const pinned = list.filter((r) => r.pinned).sort((a, b) => a.rank - b.rank || byRecent(a, b));
    const rest = list.filter((r) => !r.pinned);
    const active = rest.filter((r) => r.rank <= RANK.done).sort((a, b) => a.rank - b.rank || byRecent(a, b));
    const working = rest.filter((r) => r.state === "working").sort((a, b) => a.since - b.since);
    const settled = rest.filter((r) => r.state === "idle").sort(byRecent);

    if (pinned.length && section("pinned", "固定", pinned.length, false)) pinned.forEach((r) => row("card", r));
    if (active.length) { if (out.length) gap("active"); active.forEach((r) => row("card", r)); }
    if (working.length) {
      if (out.length) gap("working");
      if (section("working", "作業中", working.length, true)) working.forEach((r) => row("card", r));
    }
    if (settled.length) {
      if (out.length) gap("settled");
      if (section("settled", "待機", settled.length, true)) {
        const lim = q ? settled.length : settledLimit();
        settled.slice(0, lim).forEach((r) => row("slim", r));
        if (settled.length > lim) out.push(keep("more", { key: "more", kind: "more", count: settled.length - lim }));
      }
    }
    if (!list.length) out.push(keep("empty", { key: "empty", kind: "empty", text: q ? "見つかりません" : "セッションはありません" }));
    return sweep(out);
  }

  // フォルダ：ワークスペースごと。グループがあれば見出しの下にまとめる
  const groups = new Map(m.groups.map((g) => [g.id, g]));
  const seenGroup = new Set();
  const folder = (f) => {
    const rows = f.rows.filter((r) => matches(r, q) || (q && f.title.toLowerCase().includes(q)));
    if (q && !rows.length) return;
    const open = !shut["f:" + f.id];
    const waiting = f.rows.filter((r) => r.state === "input").length;
    const editKey = ed === "w:" + f.id;
    if (out.length && out[out.length - 1].kind !== "group") gap("f:" + f.id, 6);
    out.push(keep("f:" + f.id + (editKey ? ":edit" : ""), {
      key: "f:" + f.id + (editKey ? ":edit" : ""), kind: editKey ? "fedit" : "folder",
      id: f.id, title: f.title, selected: f.selected, pinned: f.pinned, dir: f.dir,
      count: f.rows.length, waiting, open, indent: !!f.group, hiddenUnread: f.hiddenUnread,
    }));
    if (!open) return;
    const sorted = rows.slice().sort((a, b) => a.rank - b.rank || b.at - a.at);
    const showAll = q || shut["all:" + f.id];
    sorted.slice(0, showAll ? sorted.length : FOLDER_PREVIEW).forEach((r) => row("slim", { ...r, indent: !!f.group, nest: true }));
    if (!showAll && sorted.length > FOLDER_PREVIEW) {
      out.push(keep("fm:" + f.id, { key: "fm:" + f.id, kind: "fmore", id: f.id, count: sorted.length - FOLDER_PREVIEW }));
    }
  };
  for (const f of m.folders) {
    const g = f.group && groups.get(f.group);
    if (!g) { folder(f); continue; }
    if (seenGroup.has(g.id)) continue;
    seenGroup.add(g.id);
    if (out.length) gap("gr:" + g.id);
    out.push(keep("gr:" + g.id, { key: "gr:" + g.id, kind: "group", id: g.id, label: g.name ?? "", collapsed: !!g.collapsed }));
    if (!g.collapsed) m.folders.filter((x) => x.group === g.id).forEach(folder);
  }
  if (!out.length) out.push(keep("empty", { key: "empty", kind: "empty", text: q ? "見つかりません" : "ワークスペースはありません" }));
  return sweep(out);
});

// ---------- cmux への操作 ----------
function focusSession(r) {
  note("クリック: 行" + (r?.focused ? "（開いている）" : "") + " +" + clickGap() + "ms");
  if (DEMO || !r) return;
  // 完了（未読）のセッションは、開いたら既読にする
  if (r.state === "done" || r.state === "unread") markRead(r);
  // すでに開いているセッションには何も送らない。送るとキーボードの入力先が端末へ移り、
  // ダブルクリックで出した名前の入力欄に文字を打てなくなる
  if (r.focused) return;
  markPending(r.wsId, r.tabId);
  cmux("workspace.select", { workspace_id: r.wsId });
  if (r.surfaceId) cmux("surface.focus", { surface_id: r.surfaceId, workspace_id: r.wsId });
}
function selectWorkspace(id) {
  note("クリック: 見出し +" + clickGap() + "ms");
  if (DEMO || !id) return;
  markPending(id, null);
  cmux("workspace.select", { workspace_id: id });
}
function newWorkspace() {
  if (DEMO) return;
  const cur = model().folders.find((f) => f.selected);
  cmux("workspace.create", cur?.dir ? { cwd: cur.dir, focus: true } : { focus: true });
}
function newSession(wsId) {
  if (DEMO || !wsId) return;
  cmux("surface.create", { workspace_id: wsId, type: "terminal", focus: true });
}
const tabAction = (r, action, extra = {}) => {
  if (DEMO || !r) return null;
  return cmux("tab.action", { action, workspace_id: r.wsId, surface_id: r.surfaceId, ...extra });
};
const startRename = (r) => { note("1 入力欄を出す: " + (r?.title ?? "?")); setEditing("t:" + r.tabId); };
// タブの既読は tab.action mark_read だけで、通知の未読も「未読にする」の印も消える
// （Workspace.markPanelRead。試験で確認済み）。ワークスペースの mark_read は
// 同じワークスペースのほかのタブの通知まで既読にするので、ここでは使わない
function markRead(r) {
  if (DEMO || !r) return;
  if (marked.delete(r.tabId)) bumpMarks();
  tabAction(r, "mark_read");
}
function markUnread(r) {
  if (DEMO || !r) return;
  marked.set(r.tabId, epoch());
  bumpMarks();
  tabAction(r, "mark_unread");
}

function renameSession(r, text) {
  setEditing(null);
  const title = String(text ?? "").trim();
  note("2 確定を受け取った: 「" + title + "」 surface=" + (r?.surfaceId ? "あり" : "なし"));
  if (!r || DEMO) return;
  if (!title) { tabAction(r, "clear_name"); return; }
  if (title === r.title) { note("2 確定: 名前が同じなので何もしない"); return; }
  setRenamed("t:" + r.tabId, title);
  tabAction(r, "rename", { title });
  note("3 送った: 「" + title + "」");
}
const startRenameWorkspace = (f) => { note("1 入力欄を出す（ワークスペース）: " + (f?.title ?? "?")); setEditing("w:" + f.id); };
function renameWorkspace(f, text) {
  setEditing(null);
  const title = String(text ?? "").trim();
  note("2 確定を受け取った（ワークスペース）: 「" + title + "」");
  if (!f || DEMO) return;
  if (!title) { cmux("workspace.action", { action: "clear_name", workspace_id: f.id }); return; }
  if (title === f.title) { note("2 確定: 名前が同じなので何もしない"); return; }
  setRenamed("w:" + f.id, title);
  cmux("workspace.action", { action: "rename", workspace_id: f.id, title });
  note("3 送った（ワークスペース）: 「" + title + "」");
}

// 状態がおかしいときの手がかり。そのワークスペースのタブとエージェントの生データをコピーする
function copyDiagnostics(wsId) {
  const w = (data.workspaces() ?? []).find((x) => x.id === wsId);
  if (!w) return;
  clipboard.write(JSON.stringify({
    tabs: (w.tabs ?? []).map((t) => ({ id: t.id, surfaceId: t.surfaceId, title: t.title, hasUnread: t.hasUnread, focused: t.focused })),
    agents: (w.agents ?? []).map((a) => ({ id: a.id, kind: a.kind, status: a.status, panelId: a.panelId, surfaceId: a.surfaceId, sinceEpoch: a.sinceEpoch })),
    status: w.status,
  }, null, 1));
}

// ダブルクリックはこちらで判定する。cmux の onDoubleTap は、実機で 2 回のクリックが 155ms 間隔で
// 届いていても発火しなかった（診断で確認）。さらに cmux は doubletap のイベントでも入力欄の
// フォーカス許可を取り直すため、tap で出した入力欄がフォーカスを得られなくなる
// （SceneAutofocusGate.deliver）。そこで tap だけを使い、同じ行が 500ms 以内に 2 回押されたら
// ダブルクリックとみなす。2 回目は単独のクリックの処理（移動）を走らせない
const DOUBLE_MS = 500;
let lastTap = null;
function tapOrDouble(key, single, double) {
  const now = Date.now();
  if (lastTap && lastTap.key === key && now - lastTap.at < DOUBLE_MS) {
    lastTap = null;
    note("ダブルクリック +" + clickGap() + "ms");
    double();
    return;
  }
  lastTap = { key, at: now };
  single();
}

// ---------- 行 ----------
// 文字の左端はすべて paddingHorizontal(10) の線にそろえる
const rowBox = (v) => v.paddingHorizontal(10).cornerRadius(8).frame({ maxWidth: "infinity" });

// 右端の状態。入力待ちだけ朱の帯に白抜き。それ以外は記号と言葉を墨の濃淡で
function statusSlot(e) {
  return ZStack({ alignment: "trailing" }, [
    Text(() => (e().state === "input" ? "入力待ち" : "")).font(11).weight("semibold").color(WHITE)
      .paddingHorizontal(() => (e().state === "input" ? 6 : 0))
      .paddingVertical(() => (e().state === "input" ? 1 : 0))
      .background(() => (e().state === "input" ? SHU : null)).cornerRadius(4),
    Text(() => {
      const r = e();
      if (r.state === "input") return "";
      if (r.state === "working") return "◌ " + (r.time || "作業中");
      if (r.state === "done") return "✓ 完了";
      if (r.state === "unread") return "● 未読";
      return r.time;
    })
      .font(11).monospaced().color(INK)
      .weight(() => (e().rank === RANK.done ? "semibold" : "regular"))
      .opacity(() => (e().rank === RANK.done ? 1 : SOFT)),
  ]).layoutPriority(2);
}

function sessionMenu(e) {
  return [
    Button("名前を変更", () => startRename(e())),
    Button("自動の名前に戻す", () => tabAction(e(), "clear_name")),
    Button(() => (e().pinned ? "固定を外す" : "固定する"), () => tabAction(e(), e().pinned ? "unpin" : "pin")),
    Button("既読にする", () => markRead(e())),
    Button("未読にする", () => markUnread(e())),
    Divider(),
    Button("フォルダのパスをコピー", () => clipboard.write(e().dir)),
    Button("ブランチ名をコピー", () => clipboard.write(e().branch)),
    Button("診断情報をコピー", () => copyDiagnostics(e().wsId)),
  ];
}

// 受信箱の行：1 行目に題名と状態、2 行目にワークスペースとブランチ
function cardRow(e) {
  return rowBox(VStack({ spacing: 2, alignment: "leading" }, [
    HStack({ spacing: 8 }, [
      // 作業中は題名だけ一段引く。行ごと薄くすると補足の文字が 3:1 を割るため
      Text(() => e().title).font(13)
        .weight(() => (e().rank <= RANK.done ? "semibold" : "regular"))
        .color(INK).opacity(() => (e().state === "working" ? RECEDE : 1)).lineLimit(1).truncation("tail")
        .frame({ maxWidth: "infinity", alignment: "leading" }),
      statusSlot(e),
    ]),
    Text(() => e().wsTitle + (e().branch ? "  ·  " + e().branch : "")).font(11).color(INK).opacity(SOFT)
      .lineLimit(1).truncation("middle").frame({ maxWidth: "infinity", alignment: "leading" }),
  ]).paddingVertical(6))
    .background(() => (e().focused ? ACTIVE : null))
    .hoverBackground(() => (e().focused ? ACTIVE : HOVER))
    .cursor("pointer")
    .onTap(() => tapOrDouble("t:" + e().tabId, () => focusSession(e()), () => startRename(e())))
    .contextMenu(sessionMenu(e));
}

// 待機・フォルダの行：1 行だけ
function slimRow(e) {
  return rowBox(HStack({ spacing: 8 }, [
    Text(() => e().title).font(12.5)
      .weight(() => (e().rank <= RANK.done ? "semibold" : "regular"))
      .color(INK).opacity(() => (e().rank <= RANK.done || e().focused ? 1 : 0.86))
      .lineLimit(1).truncation("tail")
      .frame({ maxWidth: "infinity", alignment: "leading" }),
    statusSlot(e),
  ]).paddingVertical(4))
    // フォルダの中では、題名の左端をフォルダ名の左端（矢印 12 ＋ 間 6）にそろえる
    .marginLeading(() => (e().indent ? 12 : 0) + (e().nest ? 18 : 0))
    .background(() => (e().focused ? ACTIVE : null))
    .hoverBackground(() => (e().focused ? ACTIVE : HOVER))
    .cursor("pointer")
    .onTap(() => tapOrDouble("t:" + e().tabId, () => focusSession(e()), () => startRename(e())))
    .contextMenu(sessionMenu(e));
}

function editRow(e, onSubmit, placeholder) {
  return rowBox(TextField(() => e().title, {
    placeholder,
    onSubmit: (t) => onSubmit(e(), t),
    onCancel: () => { note("2 取り消し（Esc）を受け取った"); setEditing(null); },
    onEdit: (t) => note("1 入力中: 「" + (t ?? "") + "」"),
  }).font(13).frame({ maxWidth: "infinity" }).paddingVertical(5))
    .marginLeading(() => (e().indent ? 12 : 0))
    .background(ACTIVE);
}

// 区切りの見出し（固定・作業中・待機）。数は控えめに、畳めるものは押して畳む
function sectionRow(e) {
  return rowBox(HStack({ spacing: 6 }, [
    Text(() => e().label).font(11).weight("semibold").color(INK).opacity(SOFT),
    Text(() => String(e().count)).font(11).monospaced().color(INK).opacity(SOFT),
    Spacer(),
    Image("chevron.right").font(9).weight("semibold").color(INK)
      .opacity(() => (e().collapsible ? SOFT : 0))
      .rotation(() => (e().collapsed ? 0 : 90))
      .frame({ width: 12, height: 12 }),
  ]).paddingVertical(3))
    .cursor(() => (e().collapsible ? "pointer" : "default"))
    .onTap(() => { if (e().collapsible) toggle("s:" + e().id); });
}

function folderRow(e) {
  return rowBox(HStack({ spacing: 6 }, [
    Image("chevron.right").font(9).weight("semibold").color(INK).opacity(SOFT)
      .rotation(() => (e().open ? 90 : 0))
      .frame({ width: 12, height: 14 })
      .onTap(() => toggle("f:" + e().id)),
    Text(() => e().title).font(13).weight("semibold").color(INK)
      .lineLimit(1).truncation("tail").frame({ maxWidth: "infinity", alignment: "leading" }),
    ZStack({ alignment: "trailing" }, [
      // 畳んでいても入力待ちは見えるようにする
      ZStack({ alignment: "trailing" }, [
        Text(() => (e().waiting && !e().open ? "入力待ち " + e().waiting : "")).font(11).weight("semibold").color(WHITE)
          .paddingHorizontal(() => (e().waiting && !e().open ? 6 : 0))
          .paddingVertical(() => (e().waiting && !e().open ? 1 : 0))
          .background(() => (e().waiting && !e().open ? SHU : null)).cornerRadius(4),
        Text(() => (e().waiting && !e().open ? "" : (e().hiddenUnread ? "● 未読  " : "") + String(e().count)))
          .font(11).monospaced().color(INK).opacity(() => (e().hiddenUnread ? 1 : SOFT)),
      ]).hideOnHover(),
      Image("plus").font(11).weight("semibold").color(INK)
        .padding(3).cornerRadius(6).hoverBackground(HOVER)
        .showOnHover()
        .onTap(() => newSession(e().id)),
    ]).layoutPriority(2),
  ]).paddingVertical(6))
    .marginLeading(() => (e().indent ? 12 : 0))
    .background(() => (e().selected ? ACTIVE : null))
    .hoverBackground(() => (e().selected ? ACTIVE : HOVER))
    .cursor("pointer")
    .onTap(() => tapOrDouble("w:" + e().id, () => selectWorkspace(e().id), () => startRenameWorkspace(e())))
    .contextMenu([
      Button("新しいセッション", () => newSession(e().id)),
      Button("名前を変更", () => startRenameWorkspace(e())),
      Button("自動の名前に戻す", () => cmux("workspace.action", { action: "clear_name", workspace_id: e().id })),
      Button(() => (e().pinned ? "固定を外す" : "固定する"), () =>
        cmux("workspace.action", { action: e().pinned ? "unpin" : "pin", workspace_id: e().id })),
      Button("既読にする", () => cmux("workspace.action", { action: "mark_read", workspace_id: e().id })),
      Divider(),
      Button("フォルダのパスをコピー", () => clipboard.write(e().dir)),
    ]);
}

function groupRow(e) {
  return rowBox(HStack({ spacing: 6 }, [
    Text(() => e().label).font(11).weight("semibold").color(INK).opacity(SOFT).lineLimit(1),
    Spacer(),
    Image("chevron.right").font(9).weight("semibold").color(INK).opacity(SOFT)
      .rotation(() => (e().collapsed ? 0 : 90)).frame({ width: 12, height: 12 }),
  ]).paddingVertical(3))
    .cursor("pointer")
    .onTap(() => { if (!DEMO) cmux(e().collapsed ? "workspace.group.expand" : "workspace.group.collapse", { group_id: e().id }); });
}

function quietRow(e, onTap) {
  return rowBox(Text(() => e().text ?? ("さらに表示（" + e().count + "）")).font(11).color(INK).opacity(SOFT)
    .frame({ maxWidth: "infinity", alignment: "leading" }).paddingVertical(4))
    .hoverBackground(onTap ? HOVER : null)
    .cursor(onTap ? "pointer" : "default")
    .onTap(() => onTap && onTap(e()));
}

function entryView(e) {
  switch (e().kind) {
    case "card": return cardRow(e);
    case "slim": return slimRow(e);
    case "edit": return editRow(e, renameSession, "セッションの名前");
    case "fedit": return editRow(e, renameWorkspace, "ワークスペースの名前");
    case "section": return sectionRow(e);
    case "folder": return folderRow(e);
    case "group": return groupRow(e);
    case "more": return quietRow(e, () => setSettledLimit(settledLimit() + SETTLED_MORE));
    case "fmore": return quietRow(e, (x) => toggle("all:" + x.id));
    case "empty": return quietRow(e, null);
    default: return Rectangle({ height: e().size ?? 10 }).fill("#00000000");   // gap: 区切りの間
  }
}

// ---------- 頭の部分 ----------
const switchMode = () => setMode(mode() === "inbox" ? "folders" : "inbox");

function iconButton(name, onTap) {
  return Image(name).font(12).color(INK).opacity(SOFT)
    .padding(5).cornerRadius(6).hoverBackground(HOVER).cursor("pointer")
    .onTap(onTap);
}

function head() {
  return VStack({ spacing: 8 }, [
    HStack({ spacing: 2 }, [
      Text(dateLine).font(12).monospaced().color(INK).opacity(SOFT).lineLimit(1),
      Spacer(),
      // 受信箱とフォルダの切り替え。いまと逆の表示を絵で示す。
      // 2 つの絵を重ねて片方を透明にしている。透明な方も押されたことを受け取るので、
      // どちらが押されても切り替える
      ZStack({}, [
        iconButton("folder", switchMode).opacity(() => (mode() === "inbox" ? 1 : 0)),
        iconButton("tray", switchMode).opacity(() => (mode() === "folders" ? 1 : 0)),
      ]),
      iconButton("square.and.pencil", newWorkspace),
    ]).paddingLeading(10),
    TextField("", {
      placeholder: "検索",
      autofocus: false,
      onEdit: (t) => setQuery(t ?? ""),
      onSubmit: (t) => setQuery(t ?? ""),
      onCancel: () => setQuery(""),
    }).font(12).paddingHorizontal(10).paddingVertical(5).cornerRadius(8).background(HOVER),
  ]);
}

sidebar(() =>
  VStack({ spacing: 14 }, [
    head(),
    VStack({ spacing: 2 }, [
      ForEach({ items: entries, key: (e) => e.key }, (e) => entryView(e)),
    ]),
    Spacer(),
    Text(() => (DIAG && diag() ? "診断（押すとコピー） " + diag() : "")).font(10).monospaced().color(INK).opacity(SOFT)
      .lineLimit(6).frame({ maxWidth: "infinity", alignment: "leading" }).paddingHorizontal(10)
      .cursor("pointer").onTap(copyDiag),
    // 左下に cmux のボタンが重なるので、その分をあける
    Rectangle({ height: 36 }).fill("#00000000"),
  ])
    .padding(10)
    .frame({ maxWidth: "infinity", maxHeight: "infinity" })
);
