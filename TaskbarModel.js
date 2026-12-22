// Pure taskbar logic, tested with node (tests/model.test.js).

var MINIMIZED_WORKSPACE = "special:minimized"

function normalizeId(value) {
  var id = String(value || "").trim()
  if (id.slice(-8) === ".desktop") id = id.slice(0, -8)
  return id
}

function pinnedIds(list) {
  var source = Array.isArray(list) ? list : []
  var ids = []
  for (var i = 0; i < source.length; i++) {
    var id = normalizeId(source[i])
    if (id && ids.indexOf(id) === -1) ids.push(id)
  }
  return ids
}

function isMinimizedWorkspace(name) {
  return String(name || "") === MINIMIZED_WORKSPACE
}

// filter: "all", "monitor" or "workspace". Minimized windows always show.
function isTaskbarWindow(window, filter, monitorName, workspaceId) {
  if (!window || !window.key) return false
  if (window.minimized === true) return true
  if (!(window.workspaceId >= 1)) return false
  if (filter === "workspace") return window.workspaceId === workspaceId
  if (filter === "monitor") return !monitorName || window.monitorName === monitorName
  return true
}

// Pinned apps first, then other running apps.
function buildItems(pinned, windows, filter, monitorName, workspaceId) {
  var items = []
  var byKey = {}

  function itemFor(key, isPinned) {
    if (!byKey[key]) {
      byKey[key] = { key: key, pinned: isPinned, windows: [] }
      items.push(byKey[key])
    }
    return byKey[key]
  }

  for (var i = 0; i < (pinned || []).length; i++) {
    if (pinned[i]) itemFor(pinned[i], true)
  }
  for (var j = 0; j < (windows || []).length; j++) {
    var window = windows[j]
    if (isTaskbarWindow(window, filter, monitorName, workspaceId)) itemFor(window.key, false).windows.push(window)
  }
  return items
}

// Known keys keep their slot; newcomers go at the end.
function orderItems(items, order) {
  var byKey = {}
  for (var i = 0; i < (items || []).length; i++) byKey[items[i].key] = items[i]
  var result = []
  var placed = {}
  for (var j = 0; j < (order || []).length; j++) {
    var key = order[j]
    if (byKey[key] && !placed[key]) {
      result.push(byKey[key])
      placed[key] = true
    }
  }
  for (var k = 0; k < (items || []).length; k++) {
    if (!placed[items[k].key]) result.push(items[k])
  }
  return result
}

function orderWithKeyAt(order, key, index) {
  var keys = (order || []).filter(function(other) { return other !== key })
  keys.splice(Math.max(0, Math.min(keys.length, index)), 0, key)
  return keys
}

// Pins in the new order; pins not shown (app not installed) are kept.
function pinsInOrder(order, pinnedSet, allPinned) {
  var result = (order || []).filter(function(key) { return pinnedSet[key] === true })
  for (var i = 0; i < (allPinned || []).length; i++) {
    if (result.indexOf(allPinned[i]) === -1 && (order || []).indexOf(allPinned[i]) === -1) result.push(allPinned[i])
  }
  return result
}

// Current workspace first, then minimized, then elsewhere; cycles if one is focused.
function pickWindow(windows, workspaceId) {
  var list = windows || []
  if (list.length === 0) return -1

  function rank(window) {
    if (window.minimized) return 1
    return window.workspaceId === workspaceId ? 0 : 2
  }

  var order = list.map(function(window, index) { return index })
  order.sort(function(a, b) { return rank(list[a]) - rank(list[b]) || a - b })

  for (var i = 0; i < order.length; i++) {
    if (list[order[i]].activated) return order[(i + 1) % order.length]
  }
  return order[0]
}

// Left click: launch, minimize the only focused window, or focus/cycle.
function clickAction(windows, workspaceId, clickToMinimize) {
  var list = windows || []
  if (list.length === 0) return { action: "launch", index: -1 }
  if (clickToMinimize && list.length === 1 && list[0].activated && !list[0].minimized)
    return { action: "minimize", index: 0 }
  return { action: "focus", index: pickWindow(list, workspaceId) }
}

// Scroll step through windows, wrapping.
function stepWindow(windows, step) {
  var list = windows || []
  if (list.length === 0) return -1
  var current = -1
  for (var i = 0; i < list.length; i++) if (list[i].activated) { current = i; break }
  if (current < 0) return step > 0 ? 0 : list.length - 1
  return ((current + step) % list.length + list.length) % list.length
}

// Drop slot for a drag, counted once the dragged slot has left its place.
function dropIndex(centers, fromIndex, pointer) {
  var count = (centers || []).length
  if (count === 0) return fromIndex
  var target = count
  for (var i = 0; i < count; i++) {
    if (pointer < centers[i]) { target = i; break }
  }
  if (target > fromIndex) target -= 1
  return Math.max(0, Math.min(count - 1, target))
}

// Desktop entry for a terminal app's window (--app-id=… or org.omarchy.<cmd>).
function claimingEntryId(appId, entries) {
  var id = String(appId || "")
  if (!id) return ""
  var list = entries || []
  var flag = "--app-id=" + id
  for (var i = 0; i < list.length; i++) {
    var words = String(list[i].execString || "").split(/\s+/)
    if (words.indexOf(flag) >= 0) return list[i].id
  }
  if (id.indexOf("org.omarchy.") !== 0) return ""
  var command = id.slice("org.omarchy.".length)
  for (var j = 0; j < list.length; j++) {
    var program = String((list[j].command || [])[0] || "")
    if (list[j].runInTerminal && program.slice(program.lastIndexOf("/") + 1) === command) return list[j].id
  }
  return ""
}

function hyprAddress(address) {
  var value = String(address || "")
  if (!value) return ""
  return value.indexOf("0x") === 0 ? value : "0x" + value
}

// Aero Peek. Windows to hide get this tag; a window rule makes tagged windows
// fully transparent, and dropping the tag hands each window back its own
// opacity, whatever its rules set it to. Hyprland's Lua keeps the hidden set,
// so a call only touches windows whose state changes, and an empty list
// undoes the peek. With reset, every window is untagged first (after a reload
// or crash nothing can stay hidden).
//
// bring: a window that is not on screen (minimized, or on a workspace no
// monitor shows) is moved to the workspace under the cursor for the peek and
// raised. Hyprland's Lua remembers where it came from; the next call that
// brings a different window (or none) sends it back first.
var PEEK_TAG = "0xesmail-taskbar-peek"

function isHyprAddress(address) {
  return /^0x[0-9a-fA-F]{1,16}$/.test(String(address || ""))
}

// Sends a window brought over for a peek back where it came from. Prefixed to
// any other window action, so a click acts on the window in its real place.
function peekRestoreLua(animate) {
  return "local m = _G.taskbar_peek_moved "
    + "if m then _G.taskbar_peek_moved = nil "
    + "local t = \"address:\" .. m.a "
    + "if hl.get_window(t) then "
    + (animate ? "" : "hl.dispatch(hl.dsp.window.set_prop({ prop = \"no_anim\", value = \"1\", window = t })) ")
    + "hl.dispatch(hl.dsp.window.move({ workspace = m.ws, follow = false, window = t })) "
    + "_G.taskbar_peek_noanim = _G.taskbar_peek_noanim or {} "
    + "_G.taskbar_peek_noanim[m.a] = true "
    + "end end "
}

// Moves a window to the workspace shown on the monitor under the pointer,
// unless it is already there. For a click on a preview.
function bringHereLua(address) {
  address = hyprAddress(address)
  if (!isHyprAddress(address)) return ""
  return "do local t = \"address:" + address + "\" "
    + "local w = hl.get_window(t) "
    + "local mon = hl.get_monitor_at_cursor() "
    + "local here = mon and mon.active_workspace and mon.active_workspace.name "
    + "if w and w.workspace and here and w.workspace.name ~= here then "
    + "hl.dispatch(hl.dsp.window.move({ workspace = here, follow = false, window = t })) "
    + "end end"
}

// Show desktop, toggled. scope "all" covers the workspaces every monitor
// shows, as Windows does; "screen" only the one under the pointer. If any of
// those workspaces has windows put away by an earlier call, they come back
// (and the window that had focus gets it again); otherwise every window on
// them is minimized the way minimizeWindow does (tag + the minimized special
// workspace). Records live in Hyprland's Lua, one per workspace. The window
// list is copied before anything moves, since moving changes it.
function showDesktopLua(scope) {
  var M = MINIMIZED_WORKSPACE
  var all = scope !== "screen"
  return "_G.taskbar_desktop = _G.taskbar_desktop or {} "
    + "local D = _G.taskbar_desktop "
    + "local targets = {} "
    + (all
      ? "for _, m in ipairs(hl.get_monitors()) do local ws = m.active_workspace "
        + "if ws and ws.id and ws.id >= 1 then targets[tostring(ws.name)] = tostring(ws.id) end end "
      : "local m = hl.get_monitor_at_cursor() local ws = m and m.active_workspace "
        + "if ws and ws.id and ws.id >= 1 then targets[tostring(ws.name)] = tostring(ws.id) end ")
    + "local saved = false "
    + "for n in pairs(targets) do if D[n] then saved = true end end "
    + "if saved then "
    + "local focus = nil "
    + "for n in pairs(targets) do "
    + "local rec = D[n] "
    + "if rec then "
    + "D[n] = nil "
    + "if rec.focus then focus = rec.focus end "
    + "for i = #rec, 1, -1 do "
    + "local t = \"address:\" .. rec[i] "
    + "local w = hl.get_window(t) "
    + "if w and w.workspace and tostring(w.workspace.name) == \"" + M + "\" then "
    + "hl.dispatch(hl.dsp.window.move({ workspace = n, follow = false, window = t })) "
    + "hl.dispatch(hl.dsp.window.tag({ tag = \"-omarchy-minimized-from-\" .. targets[n], window = t })) "
    + "end end end end "
    + "if focus and hl.get_window(\"address:\" .. focus) then hl.dispatch(hl.dsp.focus({ window = \"address:\" .. focus })) end "
    + "else "
    + "local aw = hl.get_active_window() "
    + "local awa = aw and tostring(aw.address) or nil "
    + "local lists = {} "
    + "for _, w in ipairs(hl.get_windows()) do "
    + "local n = w.workspace and tostring(w.workspace.name) "
    + "if n and targets[n] then "
    + "lists[n] = lists[n] or {} "
    + "local a = tostring(w.address) "
    + "lists[n][#lists[n] + 1] = a "
    + "if a == awa then lists[n].focus = a end "
    + "end end "
    + "for n, list in pairs(lists) do "
    + "for _, a in ipairs(list) do "
    + "local t = \"address:\" .. a "
    + "hl.dispatch(hl.dsp.window.tag({ tag = \"+omarchy-minimized-from-\" .. targets[n], window = t })) "
    + "hl.dispatch(hl.dsp.window.move({ workspace = \"" + M + "\", follow = false, window = t })) "
    + "end "
    + "D[n] = list "
    + "end end"
}

// Run a little after a peek: lets moved windows animate again.
function peekAnimLua() {
  return "for a in pairs(_G.taskbar_peek_noanim or {}) do "
    + "if hl.get_window(\"address:\" .. a) then "
    + "hl.dispatch(hl.dsp.window.set_prop({ prop = \"no_anim\", value = \"unset\", window = \"address:\" .. a })) "
    + "end end "
    + "_G.taskbar_peek_noanim = {}"
}

// Opacity other windows fade to during a peek, as the rule's string.
function peekOpacity(percent) {
  var value = Math.round(Number(percent))
  if (!(value >= 0)) value = 0
  if (value > 95) value = 95
  return String(value / 100)
}

// opts.keep: the window brought over stays where it is now (it was clicked).
// opts.opacity: percent other windows keep (0 hides them).
// opts.animate: let Hyprland animate the window coming over and back.
function peekLua(addresses, reset, bring, opts) {
  opts = opts || {}
  var keep = opts.keep === true
  var noAnim = opts.animate !== true
  var opacity = peekOpacity(opts.opacity)
  var bringAddress = hyprAddress(bring)
  if (!isHyprAddress(bringAddress)) bringAddress = ""
  var want = []
  var list = addresses || []
  for (var i = 0; i < list.length; i++) {
    var address = hyprAddress(list[i])
    if (isHyprAddress(address)) want.push("[\"" + address + "\"]=true")
  }
  var o = opacity + " override "
  return "if _G.taskbar_peek_rule ~= \"" + opacity + "\" then "
    + "hl.window_rule({ name = \"" + PEEK_TAG + "\", match = { tag = \"" + PEEK_TAG + "\" }, "
    + "opacity = \"" + o + o + opacity + " override\" }) "
    + "_G.taskbar_peek_rule = \"" + opacity + "\" end "
    + "local reset = " + (reset ? "true" : "false") + " "
    + "local had = _G.taskbar_peek or {} "
    + "local want = {" + want.join(",") + "} "
    + "for _, w in ipairs(hl.get_windows()) do "
    + "local a = tostring(w.address) "
    + "if reset or (want[a] or false) ~= (had[a] or false) then "
    + "hl.dispatch(hl.dsp.window.tag({ tag = (want[a] and \"+\" or \"-\") .. \"" + PEEK_TAG + "\", window = \"address:\" .. a })) "
    + "end end "
    + "_G.taskbar_peek = want "
    + (keep ? "_G.taskbar_peek_moved = nil " : "")
    + "local bring = " + (bringAddress ? "\"" + bringAddress + "\"" : "nil") + " "
    + "if reset or (_G.taskbar_peek_moved and _G.taskbar_peek_moved.a ~= bring) then " + peekRestoreLua(!noAnim) + "end "
    + "if bring and not _G.taskbar_peek_moved then "
    + "local t = \"address:\" .. bring "
    + "local w = hl.get_window(t) "
    + "local mon = hl.get_monitor_at_cursor() "
    + "local here = mon and mon.active_workspace and mon.active_workspace.name "
    + "if w and w.workspace and here and w.workspace.name ~= here then "
    + "_G.taskbar_peek_moved = { a = bring, ws = w.workspace.name } "
    + (noAnim ? "hl.dispatch(hl.dsp.window.set_prop({ prop = \"no_anim\", value = \"1\", window = t })) " : "")
    + "hl.dispatch(hl.dsp.window.move({ workspace = here, follow = false, window = t })) "
    + "hl.dispatch(hl.dsp.window.alter_zorder({ mode = \"top\", window = t })) "
    + "_G.taskbar_peek_noanim = _G.taskbar_peek_noanim or {} "
    + "_G.taskbar_peek_noanim[bring] = true "
    + "end end"
}

if (typeof module !== "undefined") {
  module.exports = {
    MINIMIZED_WORKSPACE: MINIMIZED_WORKSPACE,
    normalizeId: normalizeId,
    pinnedIds: pinnedIds,
    isMinimizedWorkspace: isMinimizedWorkspace,
    isTaskbarWindow: isTaskbarWindow,
    buildItems: buildItems,
    orderItems: orderItems,
    orderWithKeyAt: orderWithKeyAt,
    pinsInOrder: pinsInOrder,
    pickWindow: pickWindow,
    clickAction: clickAction,
    stepWindow: stepWindow,
    dropIndex: dropIndex,
    claimingEntryId: claimingEntryId,
    hyprAddress: hyprAddress,
    PEEK_TAG: PEEK_TAG,
    peekRestoreLua: peekRestoreLua,
    peekOpacity: peekOpacity,
    peekAnimLua: peekAnimLua,
    bringHereLua: bringHereLua,
    showDesktopLua: showDesktopLua,
    isHyprAddress: isHyprAddress,
    peekLua: peekLua
  }
}
