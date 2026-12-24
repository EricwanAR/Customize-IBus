// SPDX-License-Identifier: GPL-3.0-or-later
// Event-replay regression tests for IBusInputSourceIndicator (`npm run test:replay`)

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {Fields} from '../customize-ibus@hollowman.ml/fields.js';

const assert = (cond, msg) => {
    if (!cond) throw new Error(`Assertion failed: ${msg}`);
};
export const assertEqual = (a, b, msg) => {
    if (a !== b) throw new Error(`${msg}: expected ${b}, got ${a}`);
};
const eq = assertEqual;

const findUnique = (src, marker) => {
    const i = src.indexOf(marker);
    assert(i !== -1 && src.lastIndexOf(marker) === i, `Bad marker: ${marker}`);
    return i;
};

function skipNonCode(src, i) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === '`') {
        for (i++; i < src.length && src[i] !== ch; i++)
            if (src[i] === '\\') i++;
        return i;
    }
    if (ch === '/' && src[i + 1] === '/') {
        const nl = src.indexOf('\n', i + 2);
        return nl === -1 ? src.length : nl;
    }
    if (ch === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        return end === -1 ? src.length : end + 1;
    }
    return -1;
}

function findCallEnd(src, start) {
    let depth = 0;
    for (let i = start; i < src.length; i++) {
        const next = skipNonCode(src, i);
        if (next !== -1) {
            i = next;
            continue;
        }
        if ('({['.includes(src[i])) depth++;
        else if (')}]'.includes(src[i]) && --depth === 0)
            return src[i + 1] === ';' ? i + 2 : i + 1;
    }
    throw new Error('Unmatched delimiter extracting indicator class');
}

function loadIndicatorFactory() {
    const [scriptPath] = GLib.filename_from_uri(import.meta.url);
    const extPath = GLib.build_filenamev([
        GLib.path_get_dirname(scriptPath),
        '..',
        'customize-ibus@hollowman.ml',
        'extension.js',
    ]);
    const [, bytes] = Gio.File.new_for_path(extPath).load_contents(null);
    const src = new TextDecoder().decode(bytes);
    const hStart = findUnique(src, 'const ASCIIMODES =');
    const hEnd = findUnique(src, 'const IBusOrientation =');
    const iStart = findUnique(src, 'const FOCUS_OUT_GRACE_MS =');
    const cls = findUnique(
        src,
        'const IBusInputSourceIndicator = GObject.registerClass('
    );
    const iEnd = findCallEnd(src, src.indexOf('(', cls));
    const deps =
        'GLib,Gio,GObject,Clutter,St,Mtk,Meta,IBus,Pango,BoxPointer,Main,InputSourceManager,IBusManager,CandidatePopup,gsettings,Fields,global,_';
    const body = `'use strict';\n${src.slice(hStart, hEnd)}\n${src.slice(iStart, iEnd)}\nreturn {IBusInputSourceIndicator};`;
    return new Function(...deps.split(','), body);
}

const INDICATOR_FACTORY = loadIndicatorFactory();

class Emitter {
    constructor() {
        this._id = 1;
        this._h = new Map();
    }
    connect(sig, cb) {
        const id = this._id++;
        this._h.set(id, {sig, cb});
        return id;
    }
    disconnect(id) {
        this._h.delete(id);
    }
    emit(sig, ...args) {
        for (const h of [...this._h.values()])
            if (h.sig === sig) h.cb(this, ...args);
    }
}

class FakeClockGLib {
    constructor(nowUs = 1_000_000_000) {
        Object.assign(this, {
            PRIORITY_DEFAULT: 0,
            SOURCE_REMOVE: false,
            SOURCE_CONTINUE: true,
            nowUs,
        });
        this._id = 1;
        this._t = new Map();
    }
    get_monotonic_time() {
        return this.nowUs;
    }
    _add(d, iv, cb) {
        const id = this._id++;
        this._t.set(id, {id, due: this.nowUs + d, iv, cb});
        return id;
    }
    timeout_add(_p, ms, cb) {
        const d = Math.max(0, ms) * 1000;
        return this._add(d, d, cb);
    }
    timeout_add_seconds(_p, s, cb) {
        const d = Math.max(0, s) * 1_000_000;
        return this._add(d, d, cb);
    }
    idle_add(_p, cb) {
        return this._add(0, 0, cb);
    }
    source_remove(id) {
        return this._t.delete(id);
    }
    advanceMs(ms) {
        const end = this.nowUs + ms * 1000;
        for (;;) {
            let best = null;
            for (const t of this._t.values())
                if (
                    t.due <= end &&
                    (!best ||
                        t.due < best.due ||
                        (t.due === best.due && t.id < best.id))
                )
                    best = t;
            if (!best) break;
            this._t.delete(best.id);
            this.nowUs = best.due;
            if (best.cb() === true)
                this._t.set(best.id, {...best, due: this.nowUs + best.iv});
        }
        this.nowUs = end;
    }
    flushIdle() {
        this.advanceMs(0);
    }
    pendingCount() {
        return this._t.size;
    }
}

class FakeActor extends Emitter {
    constructor(props = {}) {
        super();
        const def = {x: 0, y: 0, width: 0, height: 0, opacity: 255};
        Object.assign(this, def, {visible: true, text: ''}, props);
        this._parent = null;
        this._children = [];
    }
    get_position() {
        return [this.x, this.y];
    }
    set_position(x, y) {
        Object.assign(this, {x, y});
    }
    get_size() {
        return [this.width, this.height];
    }
    set_size(width, height) {
        Object.assign(this, {width, height});
    }
    get_opacity() {
        return this.opacity;
    }
    set_opacity(opacity) {
        this.opacity = opacity;
    }
    get_parent() {
        return this._parent;
    }
    add_child(c) {
        c._parent = this;
        this._children.push(c);
    }
    get_children() {
        return [...this._children];
    }
    set_child(c) {
        c._parent = this;
        this._children = [c];
    }
    set_child_above_sibling() {}
    add_action() {}
    remove_action() {}
    set_style() {}
    hide() {
        this.visible = false;
        this.emit('hide');
    }
    destroy() {}
}

const DEFAULT_SETTINGS = {
    [Fields.INPUTINDTOG]: false,
    [Fields.INPUTINDASCII]: false,
    [Fields.INPUTINDSINGLE]: false,
    [Fields.INPUTINDRIGC]: false,
    [Fields.INPUTINDSCROLL]: false,
    [Fields.INPUTINDANIM]: 1,
    [Fields.INPUTINDUSEF]: false,
    [Fields.INPUTINDCUSTOMFONT]: 'Sans 16',
    [Fields.USEINPUTINDLCLK]: false,
    [Fields.INPUTINDLCLICK]: 0,
    [Fields.USEINDOPACITY]: false,
    [Fields.INDOPACITY]: 255,
    [Fields.USEINDSHOWD]: false,
    [Fields.INPUTINDSHOW]: 1,
    [Fields.USEINDAUTOHID]: true,
    [Fields.INPUTINDHID]: 1,
};
const DEF_FRAME = {x: 0, y: 0, width: 1920, height: 1080};
const createWindow = (id = 'w1', rect = DEF_FRAME) => ({
    id,
    protocol_to_stage_rect: r => r,
    get_frame_rect: () => rect,
    get_compositor_private: () => ({
        x: rect.x,
        y: rect.y,
        get_resource_scale: () => 1,
    }),
});
const param = () => ({});
const STUBS = {
    GObject: {
        ParamFlags: {WRITABLE: 2, READWRITE: 3},
        param_spec_boolean: param,
        param_spec_uint: param,
        param_spec_string: param,
        registerClass: (_m, c) => c,
    },
    Clutter: {
        BUTTON_PRIMARY: 1,
        BUTTON_SECONDARY: 3,
        EVENT_PROPAGATE: false,
        Orientation: {VERTICAL: 1},
        ScrollDirection: {UP: 0, DOWN: 1},
        ModifierType: {BUTTON1_MASK: 1},
        Actor: FakeActor,
    },
    St: {Side: {TOP: 0, BOTTOM: 2}, BoxLayout: FakeActor, Label: FakeActor},
    Mtk: {
        Rectangle: class {
            constructor(p) {
                Object.assign(this, p);
            }
        },
    },
    Meta: {Cursor: {DEFAULT: 0, MOVE: 1}},
    IBus: {PropState: {CHECKED: 1}},
    Pango: {SCALE: 1024, Style: {NORMAL: 0}},
};
const SRC = {
    en: {type: 'xkb', id: 'us', shortName: 'en', index: 0},
    gb: {type: 'xkb', id: 'gb', shortName: 'en', index: 1},
    fr: {type: 'xkb', id: 'fr', shortName: 'fr', index: 1},
    zh: {type: 'ibus', id: 'libpinyin', shortName: 'zh', index: 1},
};

export function createHarness(opts = {}) {
    const clock = new FakeClockGLib();
    const uiGroup = new FakeActor();
    const panelGroup = new FakeActor();
    const keyboardBox = new FakeActor();
    panelGroup.add_child(keyboardBox);
    uiGroup.add_child(panelGroup);

    class FakeBoxPointer extends FakeActor {
        constructor(side) {
            super({visible: false});
            this._arrowSide = side;
            this.bin = new FakeActor();
            this.openLog = [];
            this.lastPositionedRect = null;
        }
        setPosition(a) {
            this.lastPositionedRect = {
                x: a.x,
                y: a.y,
                w: a.width,
                h: a.height,
            };
        }
        open(animation) {
            this.visible = true;
            const r = this.lastPositionedRect;
            this.openLog.push({
                animation,
                timeUs: clock.nowUs,
                label: this._inputIndicatorLabel?.text ?? '',
                rect: r ? {...r} : null,
            });
        }
        close() {
            this.visible = false;
        }
    }

    let win = opts.window !== undefined ? opts.window : createWindow();
    let src = opts.initialSource ?? SRC.en;
    let ext = Boolean(opts.externalKeyboard);
    let extName = opts.externalShortName ?? 'en';
    const labels = {};
    const calcIndex = s => (ext ? 1 : 0) + s.index;
    const setLbl = (s, t) => {
        labels[calcIndex(s)] = {get_text: () => t};
    };
    const extSrc = () => ({
        type: 'external',
        id: 'external',
        shortName: extName,
        index: -1,
    });
    setLbl(src, opts.initialLabel ?? src.shortName);
    if (ext) setLbl(extSrc(), extName);

    const Main = {
        layoutManager: {
            uiGroup,
            keyboardBox,
            monitors: [{index: 0}],
            addTopChrome: a => uiGroup.add_child(a),
        },
        overview: new Emitter(),
        panel: {
            statusArea: {
                keyboard: {
                    menu: {isOpen: false},
                    _getCurrentSource: () => (ext ? extSrc() : src),
                    _calculateSourceIndicatorIndex: calcIndex,
                    _indicatorLabels: labels,
                },
            },
        },
    };
    const display = new Emitter();
    Object.defineProperty(display, 'focus_window', {get: () => win});
    const fakeGlobal = {
        display,
        stage: {key_focus: null},
        compositor: {get_input_panel_group: () => panelGroup},
        get_pointer: () => [0, 0, 0],
    };

    const ism = new Emitter();
    ism._switcherPopup = null;
    ism.keyboardManager = {
        isExternal: () => ext,
        get shortName() {
            return extName;
        },
    };
    Object.defineProperty(ism, 'currentSource', {
        get: () => src,
        set: v => {
            src = v;
        },
    });
    ism._getCurrentWindow = () => win;

    const ps = new Emitter();
    const pending = [];
    const ibus = {
        connected: Boolean(opts.ibusConnected),
        is_connected() {
            return this.connected;
        },
        current_input_context_async(_t, c, cb) {
            pending.push({c, cb});
        },
        current_input_context_async_finish(res) {
            if (res instanceof Error) throw res;
            return res;
        },
    };
    const ibusMgr = Object.assign(new Emitter(), {
        _panelService: opts.panelService !== undefined ? opts.panelService : ps,
        _ibus: ibus,
        activateProperty: () => {},
    });

    const cand = new Emitter();
    let candVis = false;
    Object.defineProperty(cand, 'visible', {
        get: () => candVis,
        set: v => {
            if (candVis === Boolean(v)) return;
            candVis = Boolean(v);
            cand.emit('notify::visible');
        },
    });

    const cfg = {...DEFAULT_SETTINGS, ...opts.settings};
    const bp = {
        PopupAnimation: {NONE: 0, SLIDE: 1, FADE: 2, FULL: 3},
        BoxPointer: FakeBoxPointer,
    };
    const mod = INDICATOR_FACTORY(
        clock,
        Gio,
        STUBS.GObject,
        STUBS.Clutter,
        STUBS.St,
        STUBS.Mtk,
        STUBS.Meta,
        STUBS.IBus,
        STUBS.Pango,
        bp,
        Main,
        ism,
        ibusMgr,
        cand,
        {bind: (k, t, p) => (t[p] = cfg[k])},
        Fields,
        fakeGlobal,
        s => s
    );
    const indicator = new mod.IBusInputSourceIndicator();

    return {
        clock,
        indicator,
        InputSourceManager: ism,
        CandidatePopup: cand,
        wait: ms => clock.advanceMs(ms),
        jitter: (ms = 5) => {
            ps.emit('focus-out');
            clock.advanceMs(ms);
            ps.emit('focus-in', '/org/freedesktop/IBus/InputContext_2');
        },
        get opens() {
            return indicator.openLog.length;
        },
        setWindow: w => {
            win = w;
            display.emit('notify::focus-window');
        },
        setSource: (s, label = s.shortName, emit = true) => {
            src = s;
            setLbl(s, label);
            if (emit) ism.emit('current-source-changed');
        },
        setExternal: (enabled, name = extName) => {
            ext = enabled;
            extName = name;
            setLbl(src, src.shortName);
            if (enabled) setLbl(extSrc(), name);
        },
        focusIn: (p = '/org/freedesktop/IBus/InputContext_2') =>
            ps.emit('focus-in', p),
        focusOut: () => ps.emit('focus-out'),
        cursor: (x, y, w = 2, h = 20) =>
            ps.emit('set-cursor-location', x, y, w, h),
        resolveCurrentContext: (res, {honorCancel = false} = {}) => {
            assert(pending.length > 0, 'Expected pending context request');
            const {c, cb} = pending.shift();
            cb(
                ibus,
                honorCancel && c?.is_cancelled()
                    ? new Error('Operation was cancelled')
                    : res
            );
        },
        destroy: () => {
            indicator.destroy();
            eq(clock.pendingCount(), 0, 'no leaked GLib sources');
        },
    };
}

function withH(fn, opts = {}) {
    const h = createHarness({
        ibusConnected: Boolean(opts.sync),
        initialSource: opts.source ?? SRC.en,
        externalKeyboard: opts.external,
        settings: {
            [Fields.INPUTINDTOG]: opts.only ?? true,
            [Fields.USEINDSHOWD]: Boolean(opts.delay),
        },
    });
    if (opts.focused ?? !opts.sync) {
        h.focusIn();
        h.cursor(100, 200);
        h.wait(opts.delay ? 500 : 1100);
    }
    fn(h);
    h.destroy();
}

let passed = 0;
let total = 0;
const test = (name, fn, opts) => {
    total++;
    if (opts === null) fn();
    else withH(fn, opts);
    passed++;
    console.log(`PASS: ${name}`);
};
const zh1 = {source: {...SRC.zh, index: 0}};
const en2 = {...SRC.en, index: 1};
const startSwitch = h => {
    h.InputSourceManager._switcherPopup = {};
    h.cursor(0, 0, 0, 0);
    h.focusOut();
};
// Real GS 48-51 quick switch (<150ms): InputSourcePopup destroys before activate(true).
const quickSwitch = (h, src, {holdMs = 20, focusDelayMs = 0, cursor} = {}) => {
    startSwitch(h);
    h.wait(holdMs);
    h.InputSourceManager._switcherPopup = null;
    h.setSource(src);
    if (focusDelayMs) h.wait(focusDelayMs);
    if (cursor) h.cursor(...cursor);
    h.focusIn();
};
// Real GS 48-51 long switch (>=150ms): popup fades out for 100ms after activate(true).
const longSwitch = (h, src, {holdMs = 500, focusDelayMs = 0, cursor} = {}) => {
    startSwitch(h);
    h.wait(holdMs);
    h.setSource(src);
    if (focusDelayMs) h.wait(focusDelayMs);
    if (cursor) h.cursor(...cursor);
    h.focusIn();
    h.wait(Math.max(0, 100 - focusDelayMs));
    h.InputSourceManager._switcherPopup = null;
};

test('P1-1a: unchanged source/label does not open or toggle', h => {
    h.InputSourceManager.emit('current-source-changed');
    h.cursor(100, 200);
    eq(h.opens, 1, 'no reopen or spurious toggle');
});

test('P1-1b: different source ID with identical label opens', h => {
    h.setSource(SRC.gb, 'en');
    eq(h.opens, 2, 'opened on us->gb');
    eq(h.indicator.visible, true, 'visible');
});

test(
    'P1-1c: external keymap-changed same/changed shortName',
    h => {
        h.InputSourceManager.emit('keymap-changed');
        eq(h.opens, 1, 'same shortName ignored');
        h.setExternal(true, 'fr');
        h.InputSourceManager.emit('keymap-changed');
        eq(h.opens, 2, 'changed shortName opens');
        eq(h.indicator.openLog[1].label, 'fr', 'label updated');
    },
    {external: true}
);

test('P1-2A: same-context jitter zero rect then same stays closed', h => {
    h.jitter(10);
    h.wait(5);
    h.cursor(200, 100, 0, 0);
    h.wait(10);
    h.cursor(100, 200);
    h.wait(200);
    eq(h.opens, 1, 'stays closed');
    eq(h.indicator.visible, false, 'hidden');
});

test('P1-2B: same-context jitter ignores cached, opens at new rect', h => {
    h.jitter(5);
    h.wait(5);
    h.cursor(100, 200);
    eq(h.opens, 1, 'cached rect ignored');
    h.wait(15);
    h.cursor(100, 320);
    eq(h.opens, 2, 'opens at new rect');
    eq(h.indicator.openLog[1].rect.y, 320, 'new y');
});

test('P1-2C: same-context jitter expires before later typing', h => {
    h.jitter(5);
    h.wait(5000);
    h.cursor(108, 200);
    eq(h.opens, 1, 'typing stays closed');
});

test(
    'Chromium X11 blur jitter never flashes in either mode',
    () => {
        for (const only of [false, true]) {
            withH(
                h => {
                    h.jitter(2);
                    h.wait(2);
                    h.cursor(100, 200);
                    h.wait(10);
                    h.focusOut();
                    h.wait(200);
                    eq(h.opens, 1, `no flash (only=${only})`);
                    eq(h.indicator.visible, false, `closed (only=${only})`);
                },
                {only}
            );
        }
    },
    null
);

test(
    'P1-3a: show delay timer is cancelled on focus-out',
    h => {
        h.focusIn();
        h.cursor(100, 200);
        eq(h.opens, 0, 'not open at 0ms');
        h.wait(950);
        h.focusOut();
        h.wait(200);
        eq(h.opens, 0, 'cancelled on focus-out');
    },
    {only: false, delay: true, focused: false}
);

test(
    'P1-3b: quick Super+Space opens once on focus-in and skips showDelay',
    h => {
        h.InputSourceManager._switcherPopup = {};
        h.focusOut();
        h.wait(20);
        h.InputSourceManager._switcherPopup = null;
        h.setSource(en2);
        eq(h.opens, 0, 'stays closed before focus-in');
        h.focusIn();
        eq(h.opens, 1, 'opens immediately on focus-in');
        eq(h.indicator.openLog[0].label, 'en', 'switched label');
        eq(h.indicator.openLog[0].rect.y, 200, 'preserved y');
        h.wait(1200);
        eq(h.opens, 1, 'no second open after showDelay');
    },
    {...zh1, only: false, delay: true}
);

test(
    'P2-4a/b: normal blur drops stale rect, >150ms switcher keeps it',
    () => {
        withH(h => {
            h.focusOut();
            h.wait(60_000);
            h.setSource(en2);
            h.focusIn();
            h.wait(100);
            eq(h.opens, 1, 'blur drops stale rect');
        }, zh1);
        withH(h => {
            longSwitch(h, en2);
            eq(h.opens, 2, 'switcher preserves rect');
            eq(h.indicator.openLog[1].rect.x, 100, 'preserved x');
            eq(h.indicator.openLog[1].label, 'en', 'switched label');
        }, zh1);
    },
    null
);

test(
    'P2-5a/b: post-show candidate ignored, pre-show defers',
    () => {
        withH(h => {
            h.setSource(SRC.zh);
            eq(h.opens, 2, 'toggle opens');
            h.wait(150);
            h.CandidatePopup.visible = true;
            eq(h.indicator.visible, false, 'hidden on candidate');
            h.wait(5000);
            h.CandidatePopup.visible = false;
            h.clock.flushIdle();
            eq(h.opens, 2, 'does not reopen');
        });
        withH(h => {
            h.CandidatePopup.visible = true;
            h.setSource(SRC.zh);
            eq(h.opens, 1, 'deferred while open');
            h.wait(3000);
            h.CandidatePopup.visible = false;
            h.clock.flushIdle();
            eq(h.opens, 2, 'opens once after close');
            eq(h.indicator.openLog[1].label, 'zh', 'deferred label');
        });
    },
    null
);

test(
    'P2-6: mid-focus sync accepts IC_7 and ignores IC_1',
    () => {
        withH(
            h => {
                h.resolveCurrentContext('/org/freedesktop/IBus/InputContext_7');
                h.cursor(150, 250);
                h.setSource(SRC.zh);
                eq(h.opens, 1, 'synced focus opens');
                eq(h.indicator.openLog[0].rect.x, 150, 'cursor x');
            },
            {sync: true}
        );
        withH(
            h => {
                h.resolveCurrentContext('/org/freedesktop/IBus/InputContext_1');
                h.cursor(150, 250);
                h.setSource(SRC.zh);
                eq(h.opens, 0, 'IC_1 ignored');
            },
            {sync: true}
        );
    },
    null
);

test(
    'Stale RECHECK expires in _updateVisibility()',
    h => {
        h.jitter(5);
        eq(h.opens, 1, 'suppressed during RECHECK');
        h.wait(200);
        h.focusIn();
        eq(h.opens, 2, 'opens after RECHECK expires');
    },
    {only: false}
);

test(
    'Discard context reply from previous window',
    h => {
        h.setWindow(createWindow('second'));
        h.cursor(100, 200);
        h.resolveCurrentContext('/org/freedesktop/IBus/InputContext_2');
        eq(h.opens, 0, 'stale window ignored');
    },
    {only: false, sync: true}
);

test(
    'Discard context reply after completed focus-out',
    h => {
        h.focusOut();
        h.wait(300);
        h.resolveCurrentContext('/org/freedesktop/IBus/InputContext_2');
        h.cursor(100, 200);
        eq(h.opens, 0, 'post-blur reply ignored');
    },
    {only: false, sync: true}
);

test(
    'Keep initial delayed show across same-context reset',
    h => {
        h.jitter(5);
        h.cursor(100, 200);
        h.wait(2000);
        eq(h.opens, 1, 'delayed show kept');
    },
    {only: false, delay: true}
);

test('Preserve switcher cursor across zero reset without replay', h => {
    longSwitch(h, SRC.fr);
    eq(h.opens, 2, 'opens at preserved cursor');
    eq(h.indicator.openLog[1].rect.x, 100, 'preserved x');
});

test('One switch when focus returns just across grace deadline', h => {
    quickSwitch(h, SRC.fr, {
        holdMs: 140,
        focusDelayMs: 20,
        cursor: [100, 200],
    });
    h.wait(50);
    eq(h.opens, 2, 'exactly one switch open');
    eq(h.indicator.openLog[1].rect.x, 100, 'preserved x');
    eq(h.indicator.openLog[1].label, 'fr', 'switched label');
});

test('Idle 10s then quick Super+Space across grace restores cursor', h => {
    h.wait(10_000);
    quickSwitch(h, SRC.fr, {holdMs: 140, focusDelayMs: 20});
    h.wait(60);
    eq(h.opens, 2, 'opens once after 10s idle');
    eq(h.indicator.openLog[1].rect.x, 100, 'restored x');
    eq(h.indicator.openLog[1].rect.y, 200, 'restored y');
    eq(h.indicator.openLog[1].label, 'fr', 'switched label');
});

test('Expired switcher cursor after cancel and 60s without focus', h => {
    h.InputSourceManager._switcherPopup = {};
    h.focusOut();
    h.wait(500);
    h.InputSourceManager._switcherPopup = null;
    h.wait(60_000);
    h.setSource(SRC.fr);
    h.focusIn();
    h.wait(50);
    eq(h.opens, 1, 'expired cursor dropped');
});

test('New same-window rect before focus-in used on switch', h => {
    h.focusOut();
    h.cursor(200, 300);
    h.focusIn();
    h.wait(300);
    h.setSource(SRC.fr);
    eq(h.indicator.lastPositionedRect.x, 200, 'uses new x');
    eq(h.indicator.lastPositionedRect.y, 300, 'uses new y');
});

test('Reordering the active source does not toggle', h => {
    h.setSource(en2);
    eq(h.opens, 1, 'reorder does not toggle');
});

test(
    'showDelay expiring during 20ms jitter shows on focus return',
    h => {
        h.focusIn();
        h.cursor(100, 200);
        eq(h.opens, 0, 'not open before delay');
        h.wait(990);
        h.jitter(20);
        h.wait(50);
        eq(h.opens, 1, 'shows on focus return');
        eq(h.indicator.openLog[0].rect.x, 100, 'preserved x');
        eq(h.indicator.openLog[0].rect.y, 200, 'preserved y');
    },
    {only: false, delay: true, focused: false}
);

test(
    'Dragged open indicator resists same-caret replay and follows new caret',
    h => {
        h.focusIn();
        h.cursor(100, 200);
        eq(h.indicator.visible, true, 'open initially');
        h.indicator._dummyCursor.set_position(300, 400);
        h.indicator.setPosition(h.indicator._dummyCursor, 0);
        h.cursor(100, 200);
        eq(h.indicator.lastPositionedRect.x, 300, 'keeps dragged x');
        eq(h.indicator.lastPositionedRect.y, 400, 'keeps dragged y');
        h.cursor(120, 200);
        eq(h.indicator.lastPositionedRect.x, 120, 'follows moved x');
        eq(h.indicator.lastPositionedRect.y, 200, 'follows moved y');
    },
    {only: false, focused: false}
);

test(
    'Cancelled context error callback does not throw or restore focus',
    h => {
        h.focusOut();
        h.wait(300);
        h.resolveCurrentContext('/org/freedesktop/IBus/InputContext_2', {
            honorCancel: true,
        });
        eq(h.indicator._hasFocus, false, 'focus stays false');
        h.cursor(100, 200);
        eq(h.opens, 0, 'cancelled error ignored');
    },
    {only: false, sync: true}
);

for (const fade of [false, true]) {
    test(`Focus another field after switch, fade=${fade}`, h => {
        startSwitch(h);
        h.wait(500);
        h.setSource(SRC.fr);
        if (!fade) h.InputSourceManager._switcherPopup = null;
        h.cursor(100, 200);
        h.focusIn();
        h.wait(100);
        h.InputSourceManager._switcherPopup = null;
        h.wait(1200);
        h.jitter();
        h.cursor(300, 500);
        eq(h.opens, 3, `next field opens (fade=${fade})`);
    });
}

test('Do not resurrect old coordinates in a later switcher', h => {
    startSwitch(h);
    h.wait(500);
    h.InputSourceManager._switcherPopup = null;
    h.wait(60_000);
    h.InputSourceManager._switcherPopup = {};
    h.setSource(SRC.fr);
    h.InputSourceManager._switcherPopup = null;
    h.focusIn();
    h.wait(50);
    eq(h.opens, 1, 'old coordinates not resurrected');
});

for (const delay of [10, 60]) {
    test(`Position on second toggle after first toggle at +${delay}ms`, h => {
        h.focusOut();
        h.cursor(300, 400);
        h.focusIn();
        h.wait(delay);
        h.setSource(SRC.fr);
        h.wait(80);
        eq(h.indicator.openLog[1]?.rect.x, 300, `first x at +${delay}ms`);
        h.wait(1220);
        h.setSource(SRC.gb);
        eq(h.indicator.lastPositionedRect.x, 300, `second x at +${delay}ms`);
    });
}

test(
    'Delayed display: one switch during fallback opens once at new X',
    h => {
        h.focusOut();
        h.cursor(300, 400);
        h.focusIn();
        h.wait(10);
        h.setSource(SRC.fr);
        h.wait(1200);
        eq(
            h.indicator.openLog.map(o => o.rect.x).join(','),
            '300',
            'opens once at new X'
        );
    },
    {only: false, delay: true}
);

for (const ms of [443, 449, 451]) {
    test(`New pre-focus rect while switcher fades at +${ms}ms`, h => {
        startSwitch(h);
        h.wait(ms);
        h.setSource(SRC.fr);
        h.cursor(300, 400);
        h.wait(5);
        h.focusIn();
        h.wait(100);
        h.InputSourceManager._switcherPopup = null;
        eq(h.indicator.openLog[1]?.rect.x, 300, `new x at +${ms}ms`);
    });
}

for (const [holdMs, focusDelayMs, isLong] of [
    [20, 0, false],
    [140, 20, false],
    [151, 20, true],
]) {
    test(
        `Shell switch at +${holdMs}ms skips showDelay and supports next toggle without caret replay`,
        h => {
            const startUs = h.clock.nowUs;
            if (isLong) longSwitch(h, SRC.fr, {holdMs, focusDelayMs});
            else quickSwitch(h, SRC.fr, {holdMs, focusDelayMs});
            h.wait(80);
            eq(h.opens, 1, `opens once at +${holdMs}ms`);
            eq(
                h.indicator.openLog[0].rect.x,
                100,
                `preserved x at +${holdMs}ms`
            );
            eq(
                h.indicator.openLog[0].rect.y,
                200,
                `preserved y at +${holdMs}ms`
            );
            eq(h.indicator.openLog[0].label, 'fr', `label at +${holdMs}ms`);
            assert(
                h.indicator.openLog[0].timeUs - startUs < 400_000,
                `skips 1s showDelay at +${holdMs}ms`
            );
            h.wait(1200);
            h.setSource(SRC.gb);
            h.wait(50);
            eq(h.opens, 2, `opens on next toggle at +${holdMs}ms`);
        },
        {only: false, delay: true}
    );
}

test(
    'External to internal IBus via keymap change',
    h => {
        h.setExternal(false);
        h.InputSourceManager.emit('keymap-changed');
        eq(h.indicator.openLog[1]?.label, 'zh', 'switches to ibus label');
    },
    {source: SRC.zh, external: true}
);

test(
    'Internal keymap rebuild then focus before property refresh keeps mode label',
    h => {
        h.setSource(SRC.zh, '中');
        h.wait(1200);
        h.setSource(SRC.zh, SRC.zh.shortName, false);
        h.InputSourceManager.emit('keymap-changed');
        h.jitter();
        h.cursor(300, 400);
        eq(h.indicator.openLog.at(-1)?.label, '中', 'preserves mode label');
    },
    {source: SRC.zh}
);

test(
    'No old-position flash while waiting for newer pre-focus cursor',
    h => {
        h.wait(480); // withH has already advanced 500ms
        h.focusOut();
        h.cursor(300, 400);
        h.wait(5);
        h.focusIn();
        h.wait(1100);
        eq(
            h.indicator.openLog.filter(entry => entry.rect.x === 100).length,
            0,
            'no old-position open'
        );
    },
    {only: false, delay: true}
);

test(
    'An internal keymap rebuild alone does not change IBus mode',
    h => {
        h.setSource(SRC.zh, '中');
        h.wait(1200);
        const initial = h.opens;
        // GS 50/51 _keymapChanged rebuilds labels from shortName.
        h.setSource(SRC.zh, SRC.zh.shortName, false);
        h.InputSourceManager.emit('keymap-changed');
        h.wait(1200);
        // A subsequent property notification rebuilds the InputMode label.
        h.setSource(SRC.zh, '中');
        eq(h.opens - initial, 0, 'no spurious switch');
    },
    {source: SRC.zh}
);

test('Completed switch without focus recovery, auto-hide off', h => {
    h.indicator.useindautohid = false;
    startSwitch(h);
    h.wait(140);
    h.InputSourceManager._switcherPopup = null;
    h.setSource(SRC.fr);
    h.wait(60_000);
    eq(h.indicator.visible, false, 'stays hidden without focus recovery');
});

console.log(`All ${passed}/${total} indicator replay tests passed.`);
