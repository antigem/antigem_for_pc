// The floating pet (Gemmy and friends, Settings → Pets): port of the app's ui/components/FloatingMascot.kt (PetOverlay,
// FloatingPet, the speech bubble, the long-press menu, PetPreview + its controller) and ui/onboarding/GemmyIntroDialog.kt.
// The simulation is pets/sim.ts, the drawing pets/artDraw.ts + one file per pet in pets/kinds/; picture pets (pet
// packs) are pets/pack/ (SpritePetArt on the same PetSim brain).
//
// PetLayer is mounted once at the app root and floats over every screen of the view, like the app's overlay in
// MainActivity. The pet shows once the one-time "Meet Gemmy" intro was answered and while it is on in Settings → Pets:
// both are shared view prefs (uiPrefs gemmyEnabled / gemmyIntroSeen, the phone's is_gemmy_enabled /
// has_seen_gemmy_intro), and the pet's settings are uiPrefs.petSettings (the phone's pet_settings_json format), so
// every view agrees. Only the body and the menu take pointer events (the bubble lets them through).
import { createEffect, createMemo, createRoot, createSignal, on, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { host } from '../host';
import { uiPrefs } from '../theme';
import { closeSettings, LOCAL_PETS, openSettings, setUiPref } from '../state/settings';
import { awaitingReply, firstRun, openConversation, petPlayCmd, petRasterizeReq, state } from '../state/store';
import { securityReviewDue } from './SecurityReview';
import { bestChatToOpen, glanceChats, PetGlanceCard, titledChats } from './PetGlance';
import { MAX_PARTICLES, PetLoop, PetSim, type PetTuning } from '../pets/sim';
import type { PetArt } from '../pets/art';
import { drawPet } from '../pets/artDraw';
import { DrawScope } from '../pets/draw';
import {
  createArtFor,
  createPackArt,
  createPetArt,
  DEFAULT_LOOK,
  DEFAULT_PACK_LOOK,
  linesFor,
  menuLabelsFor,
  packLines,
  packLook,
  PetLines,
  petDisplayName,
  petSettingsFromJson,
  petSettingsToJson,
  petTuning,
  PET_KINDS,
  lookOption,
  lookName,
  type PackLook,
  type PetKindId,
  type PetLook,
  type PetSettings,
} from '../pets/kinds';
import { loadedPack, packInfo, packsVersion } from '../pets/pack/packs';
import { SpritePetArt } from '../pets/pack/spriteArt';
import { fmt, T } from '../pets/texts';
import { nextFrame } from '../ui/primitives';
import { MSwitch } from './Settings';
import { openTeamsNeeds, teams, teamsOpen, teamsRoute } from '../teams/state';
import { needsLine } from '../teams/Needs';
import '../styles/gemmy.css';

// ------------------------------------------------------------------------------------------------ prefs

/** Settings → Pets → Show a floating pet (AuthPreferences.isGemmyEnabled): on by default. */
export const gemmyEnabled = () => uiPrefs()?.gemmyEnabled !== false;

/** The one-time "Meet Gemmy" dialog was answered (hasSeenGemmyIntro): the pet only appears after that. */
export const gemmyIntroSeen = () => uiPrefs()?.gemmyIntroSeen === true;

/** Turns the pet on or off; that decides it, so the intro is not needed anymore. Two prefs = two messages, and the
 *  host echoes all prefs after each: this order keeps the state in between from flashing the pet on or off. */
export function setGemmyEnabled(enabled: boolean) {
  if (enabled) {
    setUiPref('gemmyIntroSeen', true);
    setUiPref('gemmyEnabled', true);
    showPetNow();
  } else {
    setUiPref('gemmyEnabled', false);
    setUiPref('gemmyIntroSeen', true);
  }
}

/** The user's Settings → Pets choices (one JSON pref, the phone's format). */
export const petSettings = createRoot(() => createMemo(() => petSettingsFromJson(uiPrefs()?.petSettings)));

/** Changes Settings → Pets (every view follows: the host echoes the prefs). */
export function updatePetSettings(f: (s: PetSettings) => PetSettings) {
  setUiPref('petSettings', petSettingsToJson(f(petSettings())));
}

/** This view's pet, kept in the webview state (it survives the view being hidden or reloaded): where it is, and
 *  whether "Hide" sent it away. */
interface ViewPet {
  x?: number;
  y?: number;
  hidden?: boolean;
}

function viewPet(): ViewPet {
  return host.getState<{ gemmy?: ViewPet }>()?.gemmy ?? {};
}

function saveViewPet(patch: ViewPet) {
  const st = host.getState<Record<string, unknown>>() ?? {};
  host.setState({ ...st, gemmy: { ...(st.gemmy as ViewPet | undefined), ...patch } });
}

/** "Hide" (the long-press menu): gone from this view until it restarts, or Settings → Pets shows it again
 *  (the app's PetSession.hidden). */
const [hidden, setHidden] = createSignal(!!viewPet().hidden);
export const petHidden = hidden;
export function showPetNow() {
  setHidden(false);
  saveViewPet({ hidden: false });
}

// ------------------------------------------------------------------------------------------------ root layer

/** The overlay and the intro (PetOverlay + ChatScreen's "Meet Gemmy"). */
export function PetLayer() {
  const ready = () => state.initialized && uiPrefs() != null;

  // turned off: "Hide" is forgotten and it starts afresh next time (the app drops the pet and its state)
  createEffect(
    on(
      gemmyEnabled,
      (enabled) => {
        if (enabled) return;
        setHidden(false);
        saveViewPet({ hidden: false, x: -1, y: -1 });
      },
      { defer: true },
    ),
  );

  // "Meet Gemmy": once the first-run setup is done, ask once whether to show the buddy (on by default, can be turned
  // off right there); the pet itself only appears after this is answered
  const introDue = () => ready() && !firstRun() && !gemmyIntroSeen() && !securityReviewDue();
  const [showIntro, setShowIntro] = createSignal(false);
  let introTimer: number | undefined;
  createEffect(
    on(introDue, (due) => {
      clearTimeout(introTimer);
      if (due) introTimer = window.setTimeout(() => setShowIntro(true), 700); // let the chat settle after the setup steps
      else setShowIntro(false);
    }),
  );
  onCleanup(() => clearTimeout(introTimer));

  // the chat on screen is running (isCurrentChatActivelyRunning; a prompt just sent counts, like agy's optimistic send)
  const working = () => state.chat.isStreaming || awaitingReply();

  // pet_create: the host has no canvas, so a view draws the SVG frames it makes (whether a pet shows or not)
  createEffect(on(petRasterizeReq, (r) => r && void rasterizeSvg(r), { defer: true }));

  return (
    <>
      <Show when={ready() && gemmyEnabled() && gemmyIntroSeen() && !hidden()}>
        <FloatingPet
          working={working}
          onHidden={() => {
            setHidden(true);
            saveViewPet({ hidden: true });
          }}
        />
      </Show>
      <Show when={showIntro() && introDue()}>
        <GemmyIntroDialog
          onConfirm={(enabled) => {
            setShowIntro(false);
            setGemmyEnabled(enabled);
          }}
        />
      </Show>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ the overlay

/**
 * Where the pet and its particles were painted, in view px (the canvas covers the whole view: only this part is
 * cleared next frame). Generous around the body: ears, tails, axe, wings and effects reach past it.
 */
function petBounds(s: PetSim, a: PetArt, out: { x0: number; y0: number; x1: number; y1: number }) {
  const r = s.r;
  // a picture pet reaches as far as its biggest picture (a thought cloud, a laptop), turned any way
  const e = a instanceof SpritePetArt ? Math.max(a.reach, r * 3.6) : 0;
  out.x0 = s.x - Math.max(r * 3.2, e);
  out.x1 = s.x + Math.max(r * 3.2, e);
  out.y0 = s.y + s.hop - Math.max(r * 3.6, e);
  out.y1 = s.y + Math.max(0, s.hop) + Math.max(r * 2.2, e);
  for (let i = 0; i < MAX_PARTICLES; i++) {
    if (s.pLife[i] <= 0) continue;
    const e = s.pSize[i] * 2.5;
    if (s.pX[i] - e < out.x0) out.x0 = s.pX[i] - e;
    if (s.pX[i] + e > out.x1) out.x1 = s.pX[i] + e;
    if (s.pY[i] - e < out.y0) out.y0 = s.pY[i] - e;
    if (s.pY[i] + e > out.y1) out.y1 = s.pY[i] + e;
  }
}

/** FloatingPet: the full-view canvas, the touch box around the body, the speech bubble and the menu. */
function FloatingPet(props: { working: () => boolean; onHidden: () => void }) {
  let layer!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  let body!: HTMLDivElement;
  let bubbleBox!: HTMLDivElement;
  let menuBox!: HTMLDivElement;

  const s0 = petSettings();
  const sim = new PetSim(s0.size);
  sim.tuning = petTuning(s0);
  sim.lines = linesFor(s0);
  const kept = viewPet();
  if (typeof kept.x === 'number' && typeof kept.y === 'number' && kept.x >= 0) {
    // back where it was in this view (no first-frame greeting); setBounds pushes it inside a smaller view
    sim.x = kept.x;
    sim.y = kept.y;
  }
  let savedX = sim.x;
  let savedY = sim.y;
  const savePosition = () => {
    if (sim.x < 0 || (sim.x === savedX && sim.y === savedY) || !gemmyEnabled()) return;
    savedX = sim.x;
    savedY = sim.y;
    saveViewPet({ x: Math.round(sim.x), y: Math.round(sim.y) });
  };

  const [speech, setSpeech] = createSignal('');
  const [speechOn, setSpeechOn] = createSignal(false);
  const [menuOn, setMenuOn] = createSignal(false);
  const [menuEver, setMenuEver] = createSignal(false);

  // the look, pace and lines follow Settings → Pets at once (the app's remember(kind, look, size…) + SideEffect)
  const settingsNow = petSettings;
  const size = () => settingsNow().size;
  const artKey = () => {
    const s = settingsNow();
    // a picture pet: rebuilt when its pack is ready or replaced (packsVersion), or its look or work mode change
    if (s.kind === 'pack') return `pack|${s.packId}|${loadedPack(s.packId)?.version ?? -1}|${JSON.stringify(packLook(s))}|${s.workAnim}|${s.size}`;
    const look = s.looks[s.kind] ?? DEFAULT_LOOK;
    return `${s.kind}|${look.palette}|${lookOption(look, PET_KINDS[s.kind])}|${s.size}`;
  };
  let art: PetArt = createArtFor(s0, s0.size);
  sim.art = art;
  const menuLabels = createMemo(() => menuLabelsFor(settingsNow()));
  createEffect(
    on(
      artKey,
      () => {
        const s = settingsNow();
        const waited = s.kind === 'pack' && !(art instanceof SpritePetArt);
        sim.d = s.size;
        art = createArtFor(s, s.size);
        sim.art = art;
        if (sim.x >= 0) sim.place(sim.x, sim.y); // a bigger pet keeps clear of the edges
        // the picture pet came in while Gemmy stood in for it and said hello: hello again, in the pet's own words
        if (waited && art instanceof SpritePetArt && sim.speechVisible && sim.time < 4) {
          sim.lines = linesFor(s);
          sim.say(sim.lines.hello(), 2);
        }
        sim.poke(); // redraw now in the new look
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      [settingsNow, packsVersion],
      ([s]) => {
        sim.tuning = petTuning(s);
        sim.lines = linesFor(s); // a picture pet's lines come from its pack
        sim.poke();
      },
      { defer: true },
    ),
  );

  // pet_play: the pet shows a state, reaction, move or animation for a while
  createEffect(on(petPlayCmd, (c) => c && sim.remote(c.what, Math.min(60_000, Math.max(300, c.ms))), { defer: true }));

  let ctx: CanvasRenderingContext2D | null = null;
  let dpr = 1;
  const dirty = { x0: 0, y0: 0, x1: 0, y1: 0 };
  let hasDirty = false;
  /** The pixel ratio the last frame was painted with. */
  let paintedDpr = 0;
  let bubbleW = 0;
  let bubbleH = 0;
  let menuW = 0;
  let menuH = 0;
  let hideTimer: number | undefined;
  let placed = false;
  const hit = [0, 0, 0, 0];

  /** Centers a popup above the head, kept in the view; drops below it when there is no room above (anchorAboveHead). */
  const PAD = 6;
  const anchor = (el: HTMLElement, w: number, h: number) => {
    const px = Math.round(Math.min(Math.max(sim.x - w / 2, PAD), Math.max(PAD, sim.boundsW - w - PAD)));
    let px2 = px;
    // a picture pet's head may be far above the body center (a big pack, a bigger size)
    const top = art instanceof SpritePetArt ? Math.min(-sim.r * 1.8, (art.face.headTop - 0.8) * sim.r) : -sim.r * 1.8;
    let py = Math.round(sim.y + top - h);
    if (py < PAD) py = Math.round(sim.y + sim.r * 1.45);
    if (py + h > sim.boundsH - PAD) {
      // the glance is taller than the room above or below the pet: beside it (the side with more room), in the view
      py = Math.round(Math.max(PAD, Math.min(sim.y - h / 2, sim.boundsH - h - PAD)));
      const gap = sim.r * 1.6;
      px2 = Math.round(sim.x > sim.boundsW / 2 ? Math.max(PAD, sim.x - gap - w) : Math.min(sim.boundsW - w - PAD, sim.x + gap));
    }
    el.style.transform = `translate(${px2}px, ${py}px)`;
  };

  const draw = () => {
    if (!ctx) return;
    // the pixel ratio changed since the last paint (browser zoom, another screen) while the canvas kept its size in
    // pixels: the last frame's box is no longer where it was painted, so all of it goes (else frozen copies stay)
    if (hasDirty && paintedDpr !== dpr) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      hasDirty = false;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // only what the last frame painted (the canvas covers the whole view)
    if (hasDirty) ctx.clearRect(dirty.x0 - 2, dirty.y0 - 2, dirty.x1 - dirty.x0 + 4, dirty.y1 - dirty.y0 + 4);
    paintedDpr = dpr;
    // the app draws the pet in its touch box around (x, y): the same box here, moved there
    const box = sim.half * 2;
    ctx.translate(sim.x - box / 2, sim.y - box / 2);
    drawPet(new DrawScope(ctx, box, box), sim, art);
    petBounds(sim, art, dirty);
    hasDirty = true;
  };

  const onFrame = () => {
    if (sim.x < 0) return; // position not chosen yet (no bounds)
    if (!placed) {
      placed = true;
      body.style.visibility = '';
    }
    if (art instanceof SpritePetArt) {
      // a picture pet takes touches on its body and where its picture now reaches (the app's hitFrame)
      art.hitFrame(sim, hit);
      body.style.width = `${hit[2] - hit[0]}px`;
      body.style.height = `${hit[3] - hit[1]}px`;
      body.style.transform = `translate(${sim.x + hit[0]}px, ${sim.y + hit[1]}px)`;
      body.style.borderRadius = '22%';
    } else {
      const half = sim.half;
      body.style.width = body.style.height = `${half * 2}px`;
      body.style.transform = `translate(${sim.x - half}px, ${sim.y - half}px)`;
      body.style.borderRadius = '';
    }
    if (sim.speechVisible && (sim.speechText !== speech() || !speechOn())) {
      setSpeech(sim.speechText);
      bubbleW = bubbleBox.offsetWidth;
      bubbleH = bubbleBox.offsetHeight;
    }
    setSpeechOn(sim.speechVisible);
    if (sim.menuOpen && !menuOn()) setMenuEver(true);
    setMenuOn(sim.menuOpen);
    if (sim.menuOpen) {
      menuW = menuBox.offsetWidth;
      menuH = menuBox.offsetHeight;
    }
    anchor(bubbleBox, bubbleW, bubbleH);
    anchor(menuBox, menuW, menuH);
    if (sim.hideRequested && hideTimer === undefined)
      hideTimer = window.setTimeout(() => {
        sim.hideRequested = false;
        props.onHidden();
      }, 1100);
    draw();
    // where it came to rest (not every frame of a fling or a wander)
    if (!sim.held && sim.vx === 0 && sim.vy === 0) savePosition();
  };

  const loop = new PetLoop(sim, onFrame);
  devTrack(sim);

  /** The view's size (and the screen's pixel ratio) changed: new bounds, a sharp canvas, and a wake so it gets pushed
   *  back inside (the sidebar is narrow and resizable). */
  const resize = () => {
    const w = layer.clientWidth;
    const h = layer.clientHeight;
    dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(w * dpr));
    const ch = Math.max(1, Math.round(h * dpr));
    // (setting the size empties the canvas, even when it is the same: done too when only the pixel ratio changed)
    if (canvas.width !== cw || canvas.height !== ch || dpr !== paintedDpr) {
      canvas.width = cw;
      canvas.height = ch;
      hasDirty = false; // a resized canvas starts empty
    }
    sim.setBounds(w, h);
  };

  // the chat on screen started or stopped (switching to another chat is not a finished turn: no cheering)
  createEffect(on([props.working, () => state.chat.conversationId], ([w, id], prev) => sim.setAgentWorking(w, !prev || prev[1] === id)));

  // ---- other chats (PetAttentionEffects + AgentNotifier's pet cues): a badge while some wait for the user, a
  // reaction when one (not the one on screen) needs them, finishes or fails; the glance on long-press
  const glance = createMemo(() => glanceChats(titledChats()));
  // Teams' Needs-you items join the badge (docs/teams/07-pets.md § 2: the pet is the team's quiet messenger)
  const teamsLine = createMemo(() => needsLine());
  const hasGlance = () => glance().length > 0 || !!teamsLine();
  createEffect(() => {
    settingsNow().agentReact; // the badge goes when the pet stops reacting to the agent
    sim.setWaiting(titledChats().filter((g) => g.chat.waiting.length).length + teams.needItems.length);
  });
  const startedAt = Date.now();
  const announced = new Set<string>();
  const endSeen = new Map<string, number>();
  const onScreen = (id: string) => !document.hidden && state.chat.conversationId === id;
  const shortTitle = (t: string) => (t.length <= 26 ? t : `${t.slice(0, 25).trimEnd()}…`);
  createEffect(
    on(titledChats, (list) => {
      const live = new Set<string>();
      for (const { chat: c, title } of list) {
        const fresh = c.waiting.filter((w) => {
          const k = `${c.id}\0${w.id}`;
          live.add(k);
          if (announced.has(k)) return false;
          announced.add(k);
          return true;
        });
        if (fresh.length && fresh[0].since >= startedAt && !onScreen(c.id)) {
          const t = shortTitle(title);
          sim.onChatNeedsYou(sim.lines.waiting(t, fmt(T.attention.pet.needsYouValue, { value: t })));
        }
        if ((c.state === 'done' || c.state === 'error') && c.ended >= startedAt && endSeen.get(c.id) !== c.ended) {
          endSeen.set(c.id, c.ended);
          if (!onScreen(c.id)) {
            if (c.state === 'error') sim.onChatFailed(sim.lines.failed(T.attention.pet.chatFailed));
            else sim.onChatDone();
          }
        }
      }
      for (const k of [...announced]) if (!live.has(k)) announced.delete(k);
      for (const id of [...endSeen.keys()]) if (!list.some((g) => g.chat.id === id)) endSeen.delete(id);
    }),
  );
  // Teams (the app's TeamNotifier → pet cues, never a notification): a new item that needs the user ("Raj needs you"),
  // and a member's reply or result for the user in a chat that is not on screen (a cheer)
  const needsSeen = new Set<string>();
  createEffect(
    on(
      () => teams.needItems,
      (items) => {
        for (const n of items) {
          if (needsSeen.has(n.id)) continue;
          needsSeen.add(n.id);
          // quiet items (a rule suggestion, a lesson to see first) only count in the badge
          if (n.level < 3 || n.createdAt < startedAt) continue;
          const who = shortTitle(teams.members.find((v) => v.member.id === n.memberId)?.member.name ?? 'Teams');
          sim.onChatNeedsYou(sim.lines.waiting(who, fmt(T.attention.pet.needsYouValue, { value: who })));
        }
      },
    ),
  );
  const linesSeen = new Map<string, number>();
  createEffect(
    on(
      () => teams.chats,
      (chats) => {
        const co = teams.company;
        for (const v of chats) {
          const l = v.last;
          if (!l || (linesSeen.get(v.chat.id) ?? 0) >= l.seq) continue;
          linesSeen.set(v.chat.id, l.seq);
          if (l.at < startedAt || l.level < 2 || v.chat.kind === 'side') continue;
          const m = teams.members.find((x) => x.member.id === l.speaker)?.member;
          if (!m || m.notify === 'off' || co?.notifyMode !== 'smart') continue;
          if (v.chat.notifyMode === 'off' || v.chat.mutedUntil > Date.now()) continue;
          // the chat is open on the Teams page: the user sees the line already
          const r = teamsRoute();
          if (!document.hidden && teamsOpen() && r.kind === 'chat' && r.id === v.chat.id) continue;
          sim.onChatDone();
        }
      },
    ),
  );
  /** Opens a chat from the pet (a little hop first, the settings screen out of the way). */
  const openFromPet = (id: string) => {
    sim.onOpenChat();
    closeSettings();
    openConversation(id);
  };

  // fling velocity: the positions of the last 100 ms (the app adds the clamped sim position to a VelocityTracker)
  const samples: { t: number; x: number; y: number }[] = [];

  onMount(() => {
    ctx = canvas.getContext('2d');
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(layer);
    // a screen with another pixel ratio (the window moved, VS Code zoom): redraw sharp
    let dprQuery: MediaQueryList | null = null;
    const onDpr = () => {
      resize();
      watchDpr();
    };
    const watchDpr = () => {
      dprQuery?.removeEventListener('change', onDpr);
      dprQuery = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      dprQuery.addEventListener('change', onDpr);
    };
    watchDpr();
    const onVisibility = () => (document.hidden ? loop.stop() : loop.start());
    document.addEventListener('visibilitychange', onVisibility);
    if (!document.hidden) loop.start();

    const unbind = bindGestures(body, {
      // which half of the body: left or right of its center (a picture pet's touch box is not centered on it)
      onPress: (x) => sim.onPress(x - layer.getBoundingClientRect().left < sim.x ? -1 : 1),
      onTap: () => sim.onTap(),
      // a chat waits for the user: it opens (the longest waiting); else a spin
      onDoubleTap: () => {
        const best = bestChatToOpen(titledChats());
        if (best && best.chat.waiting.length && best.chat.id !== state.chat.conversationId) openFromPet(best.chat.id);
        // nothing waits in a chat, but something in Teams does: its Needs-you sheet
        else if (teams.needItems.length) {
          sim.onOpenChat();
          closeSettings();
          openTeamsNeeds();
        } else if (best && best.chat.id !== state.chat.conversationId) openFromPet(best.chat.id);
        else sim.onDoubleTap();
      },
      // the glance has more to read: open longer (the app's GLANCE_S)
      onLongPress: () => sim.onLongPress(hasGlance() ? 12 : 6),
      onDragStart: () => {
        samples.length = 0;
        body.classList.add('held');
        sim.onDragStart();
      },
      onDrag: (dx, dy, t) => {
        sim.onDrag(dx, dy);
        samples.push({ t, x: sim.x, y: sim.y });
        if (samples.length > 20) samples.shift();
      },
      onDragEnd: (cancelled, t) => {
        body.classList.remove('held');
        const [vx, vy] = cancelled ? [0, 0] : fitVelocity(samples, t);
        sim.onDragEnd(vx, vy);
      },
    });
    // the wheel over the body still scrolls what is under it
    const onWheel = (e: WheelEvent) => {
      body.style.pointerEvents = 'none';
      let el = document.elementFromPoint(e.clientX, e.clientY);
      body.style.pointerEvents = '';
      for (; el; el = el.parentElement) {
        if (el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) {
          el.scrollBy({ top: e.deltaY, left: e.deltaX });
          return;
        }
      }
    };
    body.addEventListener('wheel', onWheel, { passive: true });

    onCleanup(() => {
      unbind();
      body.removeEventListener('wheel', onWheel);
      ro.disconnect();
      dprQuery?.removeEventListener('change', onDpr);
      document.removeEventListener('visibilitychange', onVisibility);
      loop.stop();
      sim.art = null; // a picture pet stops listening to the agents
      clearTimeout(hideTimer);
      savePosition();
    });
  });

  // the menu keeps itself open while the pointer is on it (the app's 6 s, longer while being used)
  const menuPick = (fn: () => void) => (e: MouseEvent) => {
    e.stopPropagation();
    fn();
  };

  return (
    <div class="gemmy-layer" ref={layer}>
      <canvas class="gemmy-canvas" ref={canvas} style={{ opacity: settingsNow().opacity < 0.99 ? settingsNow().opacity : undefined }} />
      <div
        class="gemmy-body"
        ref={body}
        style={{ visibility: 'hidden', width: `${64 * size()}px`, height: `${64 * size()}px` }}
        role="img"
        aria-label={petDisplayName(settingsNow())}
      />
      <div class="gemmy-anchor" ref={bubbleBox}>
        <div class="gemmy-pop gemmy-bubble" classList={{ in: speechOn(), out: !speechOn() && speech() !== '' }}>
          {speech()}
        </div>
      </div>
      <div class="gemmy-anchor pet-menu-anchor" ref={menuBox}>
        <div
          class="gemmy-pop pet-menu-stack"
          classList={{ in: menuOn(), out: !menuOn() && menuEver() }}
          onPointerMove={() => menuOn() && sim.keepMenuOpen(hasGlance() ? 8 : 4)}
        >
          {/* Teams: what waits on the user there (the app's Teams entry of the pet, docs/teams/07-pets.md § 2) */}
          <Show when={menuOn() && teamsLine()}>
            <button
              class="pet-glance pet-glance-teams"
              onPointerDown={() => sim.keepMenuOpen(12)}
              onClick={(e) => {
                e.stopPropagation();
                sim.closeMenu();
                closeSettings();
                openTeamsNeeds();
              }}
            >
              <span class="pet-glance-teams-text">👥 {teamsLine()}</span>
              <span class="pet-glance-teams-open">{T.attention.notifier.open}</span>
            </button>
          </Show>
          {/* the chats that wait or work (PetGlancePanel), above the pet's own menu */}
          <Show when={menuOn() && glance().length > 0}>
            <PetGlanceCard
              list={glance()}
              onTouch={() => sim.keepMenuOpen(12)}
              onAnswer={(c, item, action, answer) => {
                sim.keepMenuOpen(12);
                host.send({ type: 'attentionAnswer', agent: c.agent, chatId: c.id, itemId: item.id, action, answer });
              }}
              onOpen={(c) => openFromPet(c.id)}
              onStop={(c) => {
                sim.keepMenuOpen(12);
                host.send({ type: 'attentionStop', agent: c.agent, chatId: c.id });
              }}
            />
          </Show>
          <div class="gemmy-menu">
          <div class="gemmy-menu-row">
            <MenuChip on={menuOn()} emoji="💃" label={T.floatingMascot.dance} onClick={menuPick(() => sim.dance())} />
            <MenuChip on={menuOn()} emoji={menuLabels().specialEmoji} label={menuLabels().specialLabel} onClick={menuPick(() => sim.special())} />
            <MenuChip on={menuOn()} emoji={menuLabels().treatEmoji} label={T.pets.common.treat} onClick={menuPick(() => sim.treat())} />
          </div>
          <div class="gemmy-menu-row">
            <MenuChip on={menuOn()} emoji="😴" label={T.floatingMascot.nap} onClick={menuPick(() => sim.nap())} />
            <MenuChip
              on={menuOn()}
              emoji="⚙️"
              label="Settings"
              onClick={menuPick(() => {
                sim.closeMenu();
                openSettings({ id: LOCAL_PETS, title: T.pets.settings.title, subtitle: T.pets.settings.subtitle });
              })}
            />
            <MenuChip on={menuOn()} emoji="👋" label="Hide" onClick={menuPick(() => sim.hide())} />
          </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One chip of the menu (MascotMenuChip): the emoji over its label, 74 × 50dp. */
function MenuChip(props: { on: boolean; emoji: string; label: string; onClick: (e: MouseEvent) => void }) {
  return (
    <button class="gemmy-chip" tabIndex={props.on ? 0 : -1} onClick={(e) => props.onClick(e)} title={props.label}>
      <span class="gemmy-chip-emoji">{props.emoji}</span>
      <span class="gemmy-chip-label">{props.label}</span>
    </button>
  );
}

/**
 * Fling velocity in px/s: a straight-line fit of the samples in the last 100 ms, stopping at a 40 ms gap (Compose's
 * VelocityTracker horizon and "pointer stopped" time). Held still before letting go = no fling.
 */
function fitVelocity(samples: { t: number; x: number; y: number }[], upAt: number): [number, number] {
  const n = samples.length;
  if (n < 2 || upAt - samples[n - 1].t > 40) return [0, 0];
  const newest = samples[n - 1].t;
  let i = n - 1;
  while (i > 0 && newest - samples[i - 1].t <= 100 && samples[i].t - samples[i - 1].t <= 40) i--;
  const count = n - i;
  if (count < 2) return [0, 0];
  let mt = 0;
  let mx = 0;
  let my = 0;
  for (let k = i; k < n; k++) {
    mt += samples[k].t;
    mx += samples[k].x;
    my += samples[k].y;
  }
  mt /= count;
  mx /= count;
  my /= count;
  let den = 0;
  let nx = 0;
  let ny = 0;
  for (let k = i; k < n; k++) {
    const dt = samples[k].t - mt;
    den += dt * dt;
    nx += dt * (samples[k].x - mx);
    ny += dt * (samples[k].y - my);
  }
  if (den === 0) return [0, 0];
  return [(nx / den) * 1000, (ny / den) * 1000];
}

// ------------------------------------------------------------------------------------------------ gestures

interface GestureHandlers {
  /** [x] = the pointer's clientX (which half of the body was pressed). */
  onPress: (x: number) => void;
  onTap: () => void;
  onDoubleTap: () => void;
  onLongPress?: () => void;
  onDragStart?: () => void;
  /** Movement in px since the last call; t = the event's time (ms). */
  onDrag?: (dx: number, dy: number, t: number) => void;
  onDragEnd?: (cancelled: boolean, t: number) => void;
}

const LONG_PRESS_MS = 400; // ViewConfiguration.longPressTimeoutMillis
const DOUBLE_TAP_MS = 300; // doubleTapTimeoutMillis
const DOUBLE_TAP_MIN_MS = 40; // doubleTapMinTimeMillis

/**
 * Compose's detectTapGestures (onPress / onTap / onDoubleTap / onLongPress) + detectDragGestures on pointer events.
 * A drag starts past the touch slop and cancels the tap and the long press; a tap waits for a possible second one;
 * the right mouse button opens the long-press menu.
 */
function bindGestures(el: HTMLElement, h: GestureHandlers): () => void {
  let id: number | null = null;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let dragging = false;
  let longFired = false;
  let second = false;
  let longTimer: number | undefined;
  let tapTimer: number | undefined;
  let firstUpAt = 0;

  const reset = () => {
    id = null;
    dragging = false;
    clearTimeout(longTimer);
    longTimer = undefined;
  };

  const down = (e: PointerEvent) => {
    if (id !== null || e.button !== 0) return;
    e.preventDefault();
    id = e.pointerId;
    try {
      el.setPointerCapture(id);
    } catch {
      /* the pointer is already gone */
    }
    startX = lastX = e.clientX;
    startY = lastY = e.clientY;
    dragging = false;
    longFired = false;
    second = false;
    if (tapTimer !== undefined) {
      clearTimeout(tapTimer);
      tapTimer = undefined;
      if (performance.now() - firstUpAt >= DOUBLE_TAP_MIN_MS) second = true;
      else h.onTap(); // too quick for a double tap: the first one was a tap, this is a new press
    }
    h.onPress(e.clientX);
    if (h.onLongPress) {
      longTimer = window.setTimeout(() => {
        longTimer = undefined;
        longFired = true;
        if (second) {
          // a long second press: the first was a single tap
          second = false;
          h.onTap();
        }
        h.onLongPress!();
      }, LONG_PRESS_MS);
    }
  };

  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    if (!dragging) {
      if (!h.onDragStart || longFired) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const dist = Math.hypot(dx, dy);
      const slop = e.pointerType === 'mouse' ? 3 : 8;
      if (dist <= slop) return;
      dragging = true;
      clearTimeout(longTimer);
      longTimer = undefined;
      if (second) {
        // the second press turned into a drag: the first was a single tap
        second = false;
        h.onTap();
      }
      h.onDragStart();
      // the movement past the slop (Compose's overSlop)
      const k = (dist - slop) / dist;
      lastX = e.clientX;
      lastY = e.clientY;
      h.onDrag?.(dx * k, dy * k, e.timeStamp);
      return;
    }
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    h.onDrag?.(dx, dy, e.timeStamp);
  };

  const up = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    const wasDragging = dragging;
    reset();
    if (wasDragging) {
      h.onDragEnd?.(false, e.timeStamp);
      return;
    }
    if (longFired) return;
    // let go outside the target (the preview, which has no drag): no tap
    const r = el.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) {
      if (second) h.onTap();
      second = false;
      return;
    }
    if (second) {
      second = false;
      h.onDoubleTap();
      return;
    }
    firstUpAt = performance.now();
    tapTimer = window.setTimeout(() => {
      tapTimer = undefined;
      h.onTap();
    }, DOUBLE_TAP_MS);
  };

  const cancel = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    const wasDragging = dragging;
    reset();
    if (wasDragging) h.onDragEnd?.(true, e.timeStamp);
    else if (second) h.onTap();
    second = false;
  };

  // right-click: the long-press menu
  const contextMenu = (e: MouseEvent) => {
    if (!h.onLongPress) return;
    e.preventDefault();
    if (id !== null || longFired) return;
    h.onLongPress();
  };

  el.addEventListener('pointerdown', down);
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('lostpointercapture', cancel);
  el.addEventListener('contextmenu', contextMenu);
  return () => {
    el.removeEventListener('pointerdown', down);
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', cancel);
    el.removeEventListener('lostpointercapture', cancel);
    el.removeEventListener('contextmenu', contextMenu);
    clearTimeout(longTimer);
    clearTimeout(tapTimer);
  };
}

/** Dev only: the live pets in `__antigem.petSims` (the mock's and the gallery's checks read their state). */
function devTrack(sim: PetSim) {
  if (!import.meta.env.DEV) return;
  const g = ((globalThis as any).__antigem ??= {}) as { petSims?: Set<PetSim> };
  const set = (g.petSims ??= new Set<PetSim>());
  set.add(sim);
  onCleanup(() => set.delete(sim));
}

// ------------------------------------------------------------------------------------------------ pet_create's pictures

/** Draws pet_create's SVG at width × height and answers with a PNG data URL (or why it could not). */
async function rasterizeSvg(r: { reqId: string; svg: string; width: number; height: number }) {
  try {
    const w = Math.max(1, Math.min(4096, Math.round(r.width)));
    const h = Math.max(1, Math.min(4096, Math.round(r.height)));
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(r.svg)}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('no canvas');
    ctx.drawImage(img, 0, 0, w, h);
    host.send({ type: 'petRasterized', reqId: r.reqId, dataUrl: c.toDataURL('image/png') });
  } catch (e) {
    host.send({ type: 'petRasterized', reqId: r.reqId, dataUrl: null, error: e instanceof Error ? e.message || e.name : String(e) });
  }
}

// ------------------------------------------------------------------------------------------------ preview

/** Lets Settings make a preview pet do things ("Try it" buttons): PetPreviewController. */
export class PetPreviewController {
  sim: PetSim | null = null;
  sayName = () => this.sim?.sayName();
  tap = () => {
    this.sim?.onPress();
    this.sim?.onTap();
  };
  wave = () => this.sim?.waveHello();
  special = () => this.sim?.special();
  treat = () => this.sim?.treat();
  dance = () => this.sim?.dance();
  spin = () => this.sim?.onDoubleTap();
  nap = () => this.sim?.nap();
  dizzy = () => this.sim?.dizzy();
  angry = () => this.sim?.angry();
  celebrate = () => this.sim?.celebrate();
  /** Acts as if the agent were working (true) or stops and celebrates (false). */
  toggleThinking = (): boolean => this.sim?.toggleThinking() ?? false;
  /** Picture pets: a state, reaction, move or animation by name for [ms]; false when it has nothing by that name. */
  play = (what: string, ms = 5000): boolean => {
    const s = this.sim;
    return !!s && !!s.art?.onRemote(s, what, ms);
  };
  /** Picture pets: a tap on one half ([side] -1 left, 1 right). */
  tapSide = (side: number) => {
    this.sim?.onPress(side);
    this.sim?.onTap();
  };
}

/** The preview's calm pace (the app's PetTuning(restAfterS = 4, sleepAfterS = 45, wander = false)). */
const PREVIEW_TUNING: PetTuning = {
  restAfterS: 4,
  sleepAfterS: 45,
  trickEvery: 1,
  wander: false,
  speech: true,
  bubbleTime: 1,
  agentReact: true,
  effects: true,
  idleFps: 30,
  moveFps: 0,
};

/**
 * A pet in place (intro dialog and Settings): same drawing and behaviour, drawn `zoom`× bigger, stays put, with its own
 * speech bubble. Click: says its name (then the usual tap reactions), double-click: spin, long-press / right-click:
 * its signature move. `interactive` false: just plays (colour swatches inside a button). `live` false: holds its pose
 * and costs nothing (a gallery card scrolled out of view: it also stops by itself when not on screen).
 */
export function PetPreview(props: {
  kind: PetKindId;
  look?: PetLook;
  /** A picture pet (its pack, its look, what it does while an agent works); Gemmy shows until it is ready. */
  packId?: string;
  packLook?: PackLook;
  workAnim?: number;
  zoom?: number;
  controller?: PetPreviewController;
  interactive?: boolean;
  showBubble?: boolean;
  dim?: boolean;
  /** Waits this long before it starts moving (a page sliding in stays smooth). */
  startDelayMs?: number;
}) {
  const zoom = props.zoom ?? 1;
  // Taller than wide: antennas, ears and the ground shadow reach well past the 48dp body. The canvas reaches past this
  // box (a Compose Canvas doesn't clip), mostly upwards, so hearts, sparkles and z's can float out of it.
  const w = 72 * zoom;
  const h = 96 * zoom;
  const mTop = 90 * zoom;
  const mSide = 50 * zoom;
  const mBottom = 24 * zoom;
  const cw = w + 2 * mSide;
  const ch = h + mTop + mBottom;

  // A huge virtual area with the pet in the middle: it never hits an edge, and no greeting on the first frame.
  const sim = new PetSim(1);
  sim.boundsW = 100_000;
  sim.boundsH = 100_000;
  sim.x = 50_000;
  sim.y = 50_000;
  sim.greet = false;
  sim.tuning = { ...PREVIEW_TUNING };
  const look = () => props.look ?? DEFAULT_LOOK;
  const kindNow = () => PET_KINDS[props.kind] ?? PET_KINDS.gemmy;
  const pLook = () => props.packLook ?? DEFAULT_PACK_LOOK;
  const makeArt = (): PetArt =>
    props.packId ? (createPackArt(props.packId, pLook(), props.workAnim ?? 1, 1) ?? createPetArt('gemmy', DEFAULT_LOOK, 1)) : createPetArt(props.kind, look(), 1);
  const makeLines = (): PetLines =>
    props.packId
      ? packLines(props.packId, pLook().nickname.trim() || packInfo(props.packId)?.name || kindNow().displayName)
      : new PetLines(kindNow(), lookName(look(), kindNow()), lookOption(look(), kindNow()) === 0);
  let art: PetArt = makeArt();
  sim.art = art;
  sim.lines = makeLines();
  if (props.controller) props.controller.sim = sim;
  createEffect(
    on(
      () =>
        props.packId
          ? `pack|${props.packId}|${loadedPack(props.packId)?.version ?? -1}|${JSON.stringify(pLook())}|${props.workAnim ?? 1}|${packInfo(props.packId)?.name}`
          : `${props.kind}|${look().palette}|${lookOption(look(), kindNow())}|${look().nickname}`,
      () => {
        art = makeArt();
        sim.art = art;
        sim.lines = makeLines();
        sim.poke();
      },
      { defer: true },
    ),
  );

  let box!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null = null;
  let dpr = 1;
  const [speech, setSpeech] = createSignal('');
  const [speechOn, setSpeechOn] = createSignal(false);

  const draw = () => {
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.translate(mSide, mTop);
    const ds = new DrawScope(ctx, w, h);
    ds.withTransform(
      (t) => t.scale(zoom, zoom, ds.center),
      () => drawPet(ds, sim, art),
    );
    if (props.showBubble !== false) {
      if (sim.speechVisible && sim.speechText !== speech()) setSpeech(sim.speechText);
      setSpeechOn(sim.speechVisible);
    }
  };
  const loop = new PetLoop(sim, draw);
  devTrack(sim);

  onMount(() => {
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    ctx = canvas.getContext('2d');
    // only while on screen and the view is visible (the app: only the gallery cards on screen move)
    let onScreen = false;
    let started = false;
    let delay: number | undefined;
    const sync = () => {
      const run = onScreen && !document.hidden;
      if (!run) {
        clearTimeout(delay);
        loop.stop();
        if (!started) draw();
        return;
      }
      if (!started && (props.startDelayMs ?? 0) > 0) {
        clearTimeout(delay);
        delay = window.setTimeout(() => {
          started = true;
          loop.start();
        }, props.startDelayMs);
        return;
      }
      started = true;
      loop.start();
    };
    const io = new IntersectionObserver((entries) => {
      onScreen = entries.some((e) => e.isIntersecting);
      sync();
    });
    io.observe(box);
    document.addEventListener('visibilitychange', sync);
    let lastNameAt = 0;
    const unbind =
      props.interactive === false
        ? () => {}
        : bindGestures(box, {
            onPress: (x) => sim.onPress(x < box.getBoundingClientRect().left + box.offsetWidth / 2 ? -1 : 1),
            onTap: () => {
              const now = Date.now();
              if (now - lastNameAt > 5000) {
                lastNameAt = now;
                sim.sayName();
              } else sim.onTap();
            },
            onDoubleTap: () => sim.onDoubleTap(),
            onLongPress: () => {
              if (sim.trick !== 'SPECIAL') sim.special();
            },
          });
    onCleanup(() => {
      unbind();
      io.disconnect();
      clearTimeout(delay);
      document.removeEventListener('visibilitychange', sync);
      loop.stop();
      sim.art = null; // a picture pet stops listening to the agents
      if (props.controller?.sim === sim) props.controller.sim = null;
    });
  });

  return (
    <div
      class="gemmy-preview"
      classList={{ passive: props.interactive === false }}
      ref={box}
      style={{ width: `${w}px`, height: `${h}px`, opacity: props.dim ? 0.4 : 1 }}
      onClick={(e) => props.interactive !== false && e.stopPropagation()}
    >
      <canvas ref={canvas} style={{ left: `${-mSide}px`, top: `${-mTop}px`, width: `${cw}px`, height: `${ch}px` }} />
      <Show when={props.showBubble !== false}>
        <div class="pet-preview-bubble">
          <div class="gemmy-pop gemmy-bubble" classList={{ in: speechOn(), out: !speechOn() && speech() !== '', small: zoom < 1.2 }}>
            {speech()}
          </div>
        </div>
      </Show>
    </div>
  );
}

/** Gemmy in place, as before (the one-time "Meet Gemmy" dialog). */
export function GemmyPreview(props: { zoom?: number; dim?: boolean }) {
  return <PetPreview kind="gemmy" zoom={props.zoom} dim={props.dim} showBubble={false} />;
}

// ------------------------------------------------------------------------------------------------ intro

/**
 * One-time "Meet Gemmy" dialog (GemmyIntroDialog.kt). The switch starts on (the pet is on by default), so the user sees
 * it exists and can turn it off right here; it is never asked again (Settings → Pets has the switch). Escape (the app's
 * back) confirms the current choice; a click outside does nothing.
 */
function GemmyIntroDialog(props: { onConfirm: (enabled: boolean) => void }) {
  const [enabled, setEnabled] = createSignal(true);
  const [shown, setShown] = createSignal(false);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') props.onConfirm(enabled());
  };
  onMount(() => {
    nextFrame(() => setShown(true));
    document.addEventListener('keydown', onKey);
  });
  onCleanup(() => document.removeEventListener('keydown', onKey));

  return (
    <Portal>
      <div class="dialog-scrim" classList={{ shown: shown() }}>
        <div class="dialog gemmy-intro" role="dialog" aria-label="Meet Gemmy">
          {/* live, tappable Gemmy (dimmed while the switch is off) on a soft glow */}
          <div class="gemmy-intro-hero">
            <div class="gemmy-intro-glow" />
            <GemmyPreview zoom={1.5} dim={!enabled()} />
          </div>
          <div class="gemmy-intro-psst">psst… tap it!</div>
          <div class="gemmy-intro-title">Meet Gemmy 👋</div>
          <div class="gemmy-intro-text">
            A little buddy that floats over the app. Drag it around or fling it, tap or double-tap it, long-press (or
            right-click) it for its menu. It thinks while your agent works and cheers when it's done.
          </div>
          <div class="gemmy-intro-switch" onClick={() => setEnabled(!enabled())}>
            <div class="item-label">
              <div class="item-title">Show Gemmy</div>
              <div class="hint">{enabled() ? 'It will float on your screens' : 'It stays hidden'}</div>
            </div>
            <MSwitch checked={enabled()} onChange={setEnabled} label="Show Gemmy" />
          </div>
          <button class="filled-btn wide gemmy-intro-go" onClick={() => props.onConfirm(enabled())}>
            {enabled() ? "Let's go!" : 'Continue without Gemmy'}
          </button>
          <div class="gemmy-intro-foot">You can pick another pet anytime in Settings → Pets.</div>
        </div>
      </div>
    </Portal>
  );
}
