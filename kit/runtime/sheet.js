'use strict';
/**
 * sheet.js - pages the kit draws over an app's own page with the GPU renderer (full-screen
 * layout, mgu-render/1): the settings and cards such as the Service app's item details.
 *
 * A sheet is driven by the display (display.js openSheet):
 *   draw(r, t)  draw on r (a 1600 x 520 Recorder, the app's page coordinates); returns the touch
 *               targets [{ x, y, w, h, act }] (act(): what a tap does; 'close' closes the sheet)
 *   move(d)     controller knob: d clicks (+ = clockwise)
 *   press()     controller press; back(): tilt left. Both return 'close' to close the sheet.
 *   top()       (optional) the controller is at the sheet's top: pushed up, it goes to the header's tabs
 *   overlay     keep the current page and active tab visible beneath the sheet
 *   title       the header's text
 *
 *   listSheet(settings)     the app's settings: inline dropdowns and switches; opts.extra: the
 *                           app's own rows at the very bottom ({ label, value, open() -> a sheet shown in its place,
 *                           its Back / 'close' back to the settings })
 *   cardSheet(spec)         a card: title, rows of label and value, action buttons
 *   list(), pill()          scrolling rows and action buttons for an app's own sheets
 */
const { withAlpha } = require('./canvas');
const G = require('./gauges');
const { t: translate } = require('./i18n');

const W = 1600, TOP = 46, BOTTOM = 512;
const ROW_H = 72, GAP = 8;

/* ---------------- drawing helpers ---------------- */
function pill(r, t, x, y, w, h, label, on, opts) {
    const c = opts && opts.color;
    if (on) G.focusRow(r, t, x, y, w, h);
    else r.gradientRect(x, y, w, h, [[0, '#23262a'], [1, '#101215']]);
    r.text(label, x + w / 2, y + h / 2 + 9, 25, on ? t.text : c || t.text, { align: 'center' });
}
function returnButton(r, t, label, focused, act) {
    const w = 150, x = W - 40 - w, y = TOP + 8;
    if (focused) G.focusRow(r, t, x, y, w, 46);
    r.stroke([[x + 32, y + 11], [x + 20, y + 23], [x + 32, y + 35]], 3, t.text);
    r.text(label, x + 51, y + 32, 25, t.text);
    return { x: x - 10, y: y - 6, w: w + 20, h: 58, act };
}
function toggle(r, t, edge, cy, on) {
    const x = edge - 20;
    r.strokeRoundRect(x - 17, cy - 17, 34, 34, 2, 2.5, on ? t.text : '#aeb5be');
    if (on) r.stroke([[x - 10, cy], [x - 3, cy + 8], [x + 12, cy - 10]], 4.5, t.text);
}
function dropdownArrow(r, t, edge, cy, expanded) {
    const x = edge - 20, d = expanded ? -6 : 6;
    r.fill([[x - 12, cy - d], [x, cy + d], [x + 12, cy - d]], t.text);
}
function chevron(r, t, x, y, c) {
    r.line(x, y - 9, x + 9, y, 3, c);
    r.line(x + 9, y, x, y + 9, 3, c);
}
function fit(r, s, size, w, font) {
    s = translate(String(s));
    if (r.textWidth(s, size, { font }) <= w) return s;
    while (s.length > 1 && r.textWidth(s + '...', size, { font }) > w) s = s.slice(0, -1);
    return s + '...';
}

/**
 * A scrolling list of rows: rows = [{ label, value, kind: 'toggle'|'more'|'dropdown', on }].
 * Draws them from y0, keeps row `focus` in view (smooth), returns the rows' rects.
 */
function list(r, t, key, rows, focus, y0, controller, picker, left = 40, end = W - 40, inset = 0) {
    // (r.extra: the page reaches lower on screen, display.js)
    const bottom = BOTTOM - inset + (r.extra || 0), H = bottom - y0;
    const total = rows.length * (ROW_H + GAP) - GAP;
    const fy = focus * (ROW_H + GAP);
    // st.y: where the list should be; st.show: where it is drawn (glides there, follows a finger at once).
    // The focused row is brought into view when the focus moves, so a finger can scroll it away.
    const st = list.scroll[key] || (list.scroll[key] = { y: 0, show: 0, focus: -1, drag: false });
    if (picker || st.focus !== focus) {
        st.focus = focus;
        if (fy < st.y) st.y = fy;
        if (fy + ROW_H > st.y + H) st.y = fy + ROW_H - H;
    }
    // A partial scroll can centre a long menu. Move its row just enough to
    // give each option a usable touch target on the roomier side.
    if (picker) st.y += picker.scrollOffset(y0 + fy - st.y + ROW_H / 2, r.extra);
    st.y = Math.max(0, Math.min(st.y, Math.max(0, total - H)));
    st.show = picker || st.drag || Math.abs(st.y - st.show) < 0.5 ? st.y : st.show + (st.y - st.show) * 0.35;
    const sy = st.show;
    const menu = picker && picker.placement(y0 + fy - sy + ROW_H / 2, r.extra);
    const rects = [];
    r.clip(0, y0, W, H);
    rows.forEach((row, i) => {
        const y = y0 + i * (ROW_H + GAP) - sy;
        if (y + ROW_H < y0 || y > bottom) return;
        const x = left, w = end - left, on = i === focus && controller;
        G.rowDivider(r, x, y + ROW_H + 3, w);
        if (on) G.focusRow(r, t, x, y, w, ROW_H);
        const cy = y + ROW_H / 2;
        let right = x + w - 28;
        // Suppress the entire trailing control if the menu would leave a fragment of it visible.
        const covered = menu && i !== focus && y < menu.y + menu.h && y + ROW_H > menu.y;
        if (!covered && row.kind === 'toggle') {
            toggle(r, t, right, cy, row.on);
            right -= 54;
        } else if (!covered && row.kind === 'dropdown') {
            dropdownArrow(r, t, right, cy, !!picker && i === focus);
            right -= 52;
        } else if (!covered && row.kind === 'more') {
            chevron(r, t, right - 9, cy, t.dim);
            right -= 34;
        }
        const vw = row.value != null ? Math.min(560, r.textWidth(String(row.value), 26)) : 0;
        // (row.color: a row of the kit's own that must stand out, e.g. Stop all in red)
        if (row.color && !on) r.fillRect(x, y + 14, 4, ROW_H - 28, row.color);
        if (!covered && row.value != null) r.text(fit(r, row.value, 26, 560), right, cy + 9, 26, on ? t.text : row.color || (row.kind === 'dropdown' ? '#d0d5dd' : t.dim), { align: 'right' });
        r.text(fit(r, row.label, 28, right - vw - 40 - (x + 28)), x + 28, cy + 10, 28, on ? t.text : row.color || t.text, row.color ? { font: 'bold' } : undefined);
        rects.push({ i, x, cy, y: Math.max(y, y0), w, h: Math.min(y + ROW_H, bottom) - Math.max(y, y0) });
    });
    r.noclip();
    if (total > H) {
        // scroll position
        const bh = Math.max(40, H * H / total), by = y0 + (H - bh) * (sy / (total - H));
        r.fillRect(end + 15, y0, 3, H, t.track);
        r.fillRect(end + 14, by, 5, bh, '#b2b6bc');
    }
    return rects;
}
list.scroll = {};

/* ---------------- settings ---------------- */
function hasChoices(s) { return s.type === 'choice' || s.type === 'number'; }
function values(s, settings) {
    if (s.type === 'choice') return (s.options || []).map((o) => [o[0], o[1]]);
    if (s.type === 'number') {
        // a value's text in the unit chosen (mgu.js Settings.numberText: "labels", "unitBy")
        const text = (v) => (settings && settings.numberText ? settings.numberText(s, v)
            : s.labels && s.labels[String(v)] !== undefined ? s.labels[String(v)] : String(v) + (s.unit ? ' ' + s.unit : ''));
        return (s.steps || []).map((v) => [v, text(v) + (s.markDefault && v === s.default ? ' (default)' : '')]);
    }
    return null;
}

// A dropdown owns input until selection or dismissal. Focus is independent of the saved value.
function dropdown(options, current, commit, dismiss) {
    return {
        focus: options.findIndex(([value]) => value === current()),
        move(d) { this.focus = G.clamp(this.focus + d, 0, options.length - 1); },
        top() { return false; },
        back: dismiss,
        press() {
            const value = options[this.focus][0];
            if (value !== current()) commit(value);
            return dismiss();
        },
        scrollOffset(cy, extra) {
            const { row, y } = this.placement(cy, extra);
            const shift = Math.max(0, 54 - row) * options.length;
            return y < cy ? -shift : shift;
        },
        placement(cy, extra = 0, gap = 40) {
            const above = cy - gap - (TOP + 64), below = BOTTOM + extra - cy - gap;
            const down = below >= ROW_H * options.length || below >= above;
            const row = Math.min(ROW_H, Math.floor((down ? below : above) / options.length));
            const h = options.length * row, y = down ? cy + gap : cy - gap - h;
            return { y, h, row };
        },
        drawOptions(r, t, edge, cy, extra = 0, gap = 40) {
            const w = 328, x = edge - w;
            const { y, h, row } = this.placement(cy, extra, gap);
            r.fillRect(x - 2, y - 2, w + 4, h + 4, '#64686d');
            r.gradientRect(x, y, w, h, [[0, '#25292e'], [1, '#101215']]);
            const saved = current();
            const targets = options.map(([value, label], i) => {
                const top = y + row * i, mid = top + row / 2;
                if (i) r.fillRect(x + 12, top, w - 24, 1, t.panelEdge);
                if (i === this.focus) G.focusRow(r, t, x, top, w, row);
                r.text(label, x + 22, mid + 10, 27, t.text);
                const cx = edge - 34;
                r.arc(cx, mid, 11, 13, 0, 360, t.text);
                if (value === saved) r.circle(cx, mid, 6, t.text);
                return { x, y: top, w, h: row, act: () => { this.focus = i; return this.press(); } };
            });
            // Hit testing stops at the first match. Outside taps never reach the underlying controls.
            targets.push({ x: 0, y: 0, w: r.w, h: r.h + extra, act: dismiss });
            return targets;
        },
    };
}

function settingPicker(settings, item, dismiss) {
    return dropdown(values(item, settings), () => settings.get(item.key),
        value => settings.set(item.key, value, 'user'), dismiss);
}

/**
 * opts: { preview (draw left pane, return list start), extra (() => the app's own rows at the bottom),
 *         first (() => recovery actions above the app controls) }
 */
function listSheet(settings, title, opts) {
    const preview = opts && opts.preview;
    // the app's own rows after its settings (top level only): [{ label, value (text or () => text), open(), color }]
    const extra = () => { try { return (opts && opts.extra && opts.extra()) || []; } catch (e) { return []; } };
    const first = () => { try { return (opts && opts.first && opts.first()) || []; } catch (e) { return []; } };
    const valueOf = (x) => (typeof x.value === 'function' ? x.value() : x.value);
    // the settings offered now (settings.shown: "hidden", "when"); those with one "group" are one row that
    // opens their own list ({ group, items })
    const offered = () => (settings.shown ? settings.schema.filter((s) => settings.shown(s)) : settings.schema.filter((s) => !s.hidden));
    const entries = (group) => {
        const out = group ? [] : first().map((x) => ({ extra: x }));
        offered().forEach((s) => {
            if (group) { if (s.group === group) out.push(s); return; }
            if (!s.group) { out.push(s); return; }
            if (!out.some((e) => e.group === s.group)) out.push({ group: s.group, items: [] });
        });
        if (!group) extra().forEach((x) => out.push({ extra: x }));
        return out;
    };
    const sh = {
        title: title || 'Settings',
        focus: 0, picker: null,
        group: null, gfocus: 0,              // group: the group whose settings are listed (focus kept in gfocus)
        child: null,                         // an extra row's own sheet, shown in the settings' place
        // Retain the root list only. Its scroll offset already lives in list.scroll.
        suspend() {
            this.release();
            this.child = this.picker = null;
            if (this.group) { this.group = null; this.focus = this.gfocus; }
            const row = this.rows()[this.focus];
            this.savedRow = row.key || row.label;
        },
        resume() {
            const index = this.rows().findIndex(row => (row.key || row.label) === this.savedRow);
            // A conditional row may disappear while the app is hidden.
            this.focus = index < 0 ? 0 : index;
        },
        dismiss() {
            extra().forEach(row => { if (row.cancel) row.cancel(); });
        },
        hasBack() { return !this.settings || !!this.group; },
        rows() {
            return entries(this.group).map((s) => (s.extra ? { label: s.extra.label, value: valueOf(s.extra), kind: s.extra.color ? null : 'more', color: s.extra.color }
                : s.group && !s.key ? { label: s.group, kind: 'more' }
                : s.type === 'bool' ? { key: s.key, label: s.label, kind: 'toggle', on: !!settings.get(s.key) }
                    : { key: s.key, label: s.label, value: settings.display(s.key), kind: hasChoices(s) ? 'dropdown' : null }));
        },
        draw(r, t, headerFocused) {
            // (its taps through fromChild too, so its Back / 'close' comes back here)
            // (a child that fails to draw is dropped, and the error goes to display.js's log: the settings come
            // back on the next frame rather than a blank sheet)
            if (this.child) {
                try { return (this.child.draw(r, t) || []).map((q) => Object.assign({}, q, { act: () => this.fromChild(q.act && q.act()) })); } catch (e) { this.child = null; throw e; }
            }
            r.clear(t.bg);
            const rows = this.rows();
            // a switch that hid settings below the focus ("when"): the focus stays on the list
            this.focus = Math.min(this.focus, rows.length - 1);
            const back = this.hasBack();
            const bounds = preview && !this.group ? preview(r, t, rows[this.focus]) : {};
            const { left = 40, right = W - 40 } = typeof bounds === 'number' ? { left: bounds } : bounds;
            if (this.group) r.text(this.group, left + 28, TOP + 40, 32, t.text);
            const targets = back ? [returnButton(r, t, 'Back', !headerFocused && this.focus === -1, () => this.back())] : [];
            const inset = back ? 0 : 28;
            const rects = list(r, t, this.key(), rows, this.focus, TOP + 74 - inset,
                !headerFocused && (!back || !this.picker), this.picker, left, right, inset);
            if (this.picker) {
                const anchor = rects.find(q => q.i === this.focus);
                return this.picker.drawOptions(r, t, anchor.x + anchor.w - 28, anchor.cy, r.extra);
            }
            rects.forEach(q => targets.push(Object.assign(q, { act: () => {
                this.focus = q.i;
                return this.choose();
            } })));
            return targets;
        },
        key() { return this.group ? 'g_' + this.group : 'settings'; },
        top() {
            if (this.child) return this.child.top ? this.child.top() : false;
            return !this.picker && this.focus <= 0;
        },
        /** touch: the list moved by dy (px, + = further down the list) while the finger is on it */
        scroll(dy) {
            if (this.picker) return;
            if (this.child) { if (this.child.scroll) this.child.scroll(dy); return; }
            const st = list.scroll[this.key()];
            if (st) { st.y += dy; st.drag = true; }
        },
        release() { if (this.child) { if (this.child.release) this.child.release(); return; } const st = list.scroll[this.key()]; if (st) st.drag = false; },
        /** what the child sheet's press / back / tap returned: its 'close' brings the settings back */
        fromChild(res) { return Promise.resolve(res).then((v) => { if (v === 'close') this.child = null; return null; }); },
        move(d) {
            if (this.child) { this.child.move(d); return; }
            if (this.picker) return this.picker.move(d);
            this.focus = G.clamp(this.focus + d, this.hasBack() ? -1 : 0, this.rows().length - 1);
        },
        press() {
            if (this.child) return this.fromChild(this.child.press());
            if (this.picker) return this.picker.press();
            if (this.focus === -1) return this.back();
            return this.choose();
        },
        choose() {
            const s = entries(this.group)[this.focus];
            if (!s) return null;
            // (an open() that throws leaves the settings as they are; display.js logs it)
            if (s.extra) { const c = s.extra.open && s.extra.open(); if (c) this.child = c; return null; }
            if (s.group && !s.key) { this.group = s.group; this.gfocus = this.focus; this.focus = 0; return null; }
            if (hasChoices(s)) {
                this.picker = settingPicker(settings, s, () => { this.picker = null; });
            } else settings.cycle(s.key, 'user');
            return null;
        },
        back() {
            if (this.child) return this.fromChild(this.child.back());
            if (this.picker) return this.picker.back();
            if (this.group) { this.group = null; this.focus = this.gfocus; return null; }
            return 'close';
        },
    };
    return sh;
}

/* ---------------- card ---------------- */
/**
 * spec: { title, heading, subtitle, color, rows: [[label, value]], note, actions: [{ label, run, color, primary }] }
 * (rows / note / actions may be functions, read on each frame). An action's run() may return
 * 'close' (or a promise of it).
 */
function cardSheet(spec) {
    const get = (k) => (typeof spec[k] === 'function' ? spec[k]() : spec[k]);
    const sh = {
        title: spec.title || '',
        focus: 0, controller: false, onClose: null,
        draw(r, t) {
            r.clear(t.bg);
            const targets = [];
            const actions = get('actions') || [];
            this.focus = Math.max(-1, Math.min(this.focus, actions.length - 1));
            const x = 40, y = TOP + 6, w = W - 80, h = BOTTOM + (r.extra || 0) - y - 4;
            r.roundRect(x, y, w, h, 18, withAlpha('#ffffff', 0.05));
            const accent = get('color') || t.sel || t.accent;
            r.roundRect(x, y, 8, h, 4, accent);
            r.text(fit(r, get('heading') || '', 40, w - 260, 'bold'), x + 44, y + 64, 40, t.text, { font: 'bold' });
            const sub = get('subtitle');
            if (sub) r.text(fit(r, sub, 24, w - 90), x + 44, y + 102, 24, accent);
            // close: top right
            const cw = 150, cx = x + w - cw - 24, cy = y + 24;
            pill(r, t, cx, cy, cw, 46, 'Close', this.controller && this.focus === -1);
            targets.push({ x: cx - 10, y: cy - 6, w: cw + 20, h: 58, act: () => 'close' });
            // label / value tiles
            const rows = (get('rows') || []).filter(Boolean);
            const tw = (w - 88 - (rows.length - 1) * 20) / Math.max(1, rows.length), ty = y + 136, th = 132;
            rows.forEach((rw, i) => {
                const tx = x + 44 + i * (tw + 20);
                r.roundRect(tx, ty, tw, th, 14, withAlpha('#ffffff', 0.06));
                r.text(String(rw[0]).toUpperCase(), tx + 24, ty + 40, 20, t.dim, { font: 'bold', spacing: 1.5 });
                r.text(fit(r, rw[1] == null ? '--' : rw[1], 44, tw - 48, 'bold'), tx + 24, ty + 102, 44, rw[2] || t.text, { font: 'bold' });
            });
            const note = get('note');
            if (note) r.text(fit(r, note, 24, w - 88), x + 44, ty + th + 50, 24, t.dim);
            // actions: bottom right
            let ax = x + w - 24;
            const ay = y + h - 24 - 58;
            for (let i = actions.length - 1; i >= 0; i--) {
                const a = actions[i], aw = Math.max(200, r.textWidth(a.label, 24, { font: 'bold' }) + 80);
                ax -= aw;
                pill(r, t, ax, ay, aw, 58, a.label, this.controller ? i === this.focus : !!a.primary, { color: a.color });   // (-1: Close)
                targets.push({ x: ax, y: ay, w: aw, h: 58, act: () => a.run && a.run() });
                ax -= 20;
            }
            return targets;
        },
        move(d) {
            this.controller = true;
            const n = (get('actions') || []).length;
            this.focus = Math.max(-1, Math.min(n - 1, this.focus + d));     // -1: Close
        },
        press() {
            this.controller = true;
            if (this.focus === -1) return 'close';
            const a = (get('actions') || [])[this.focus];
            return a && a.run ? a.run() : null;
        },
        back() { return 'close'; },
        /** on Close: pushed up, the controller goes to the header's tabs */
        top() { return this.focus === -1; },
    };
    return sh;
}

module.exports = { listSheet, cardSheet, list, pill, returnButton, toggle, dropdownArrow, dropdown, settingPicker, TOP };
