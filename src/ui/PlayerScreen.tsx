import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, Pressable, StyleSheet, Switch, Text, useWindowDimensions, View } from 'react-native';
import { bookFraction, chapterMarks, secondsLeft } from '../lib/bookStats';
import { coverColors, coverUri } from '../lib/covers';
import { loadSettings, saveSettings } from '../lib/storage';
import { Book, Settings } from '../lib/types';
import { ReadTheme, resolveTheme, THEME_ORDER, ThemeId, themeLabel, THEMES } from './readThemes';
import { formatDuration, formatSpan } from '../lib/bytes';
import { playback, SKIP_SEC } from '../lib/playback';
import { Cover } from './Cover';
import { fontFamily, LINE_HEIGHTS, MARGINS, READ_FONTS } from './fonts';
import { useConverter, usePlayback } from './hooks';
import { BookmarksList } from './BookTools';
import { AskSheet, PodcastChoices, RecapSheet } from './Companion';
import { needsRecap } from '../lib/companion';
import { Dim, Header, Prompt, Sheet } from './kit';
import { ReadAlong } from './ReadAlong';
import { SleepPanel } from './SleepPanel';

const RATES = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

/** Colours for the cover view: light text over the blurred cover. */
const COVER_THEME: ReadTheme = {
  ...THEMES.dark,
  bg: '#000000',
  panel: 'transparent',
  panelText: '#FFFFFF',
  heading: '#FFFFFF',
  line: 'rgba(255,255,255,0.22)',
  wordBg: 'rgba(255,255,255,0.92)',
  wordText: '#000000',
};

export function PlayerScreen(p: { onBack: () => void; openText: (bookId: string, i: number) => void }) {
  const st = usePlayback();
  const conv = useConverter();
  const insets = useSafeAreaInsets();
  const [cfg, setCfg] = useState<Settings | null>(null);
  const [showLook, setShowLook] = useState(false);
  const [showSleep, setShowSleep] = useState(false);
  const [showChapters, setShowChapters] = useState<false | 'chapters' | 'marks'>(false);
  const [toast, setToast] = useState<{ id: string; text: string } | null>(null);
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [extra, setExtra] = useState<null | 'ask' | 'recap' | 'podcast'>(null);
  const [busyNote, setBusyNote] = useState<string | null>(null);
  // back after a few days: offer "Previously…" once
  const offered = useRef('');
  useEffect(() => {
    const b = st.book;
    if (!b || !cfg || offered.current === b.id) return;
    offered.current = b.id;
    if (needsRecap(b, cfg.recapDays ?? 3)) setExtra('recap');
  }, [st.book?.id, !!cfg]);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mark = async (withNote: boolean) => {
    const bm = await playback.addBookmark();
    if (!bm) return;
    if (withNote) return setNoteFor(bm.id);
    setToast({ id: bm.id, text: bm.text ? `“${bm.text.slice(0, 60)}${bm.text.length > 60 ? '…' : ''}”` : 'Bookmarked' });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  };
  const [, tick] = useState(0);
  useEffect(() => void loadSettings().then(setCfg), []);
  // re-check auto theme every minute (switches to OLED Night at 8 pm)
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 60e3);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!cfg?.keepAwake) return;
    void activateKeepAwakeAsync('reader').catch(() => {});
    return () => {
      void deactivateKeepAwake('reader');
    };
  }, [cfg?.keepAwake]);
  const set = (patch: Partial<Settings>) => {
    if (!cfg) return;
    const n = { ...cfg, ...patch };
    setCfg(n);
    void saveSettings(n);
  };
  if (!st.book || !cfg) return <View style={{ flex: 1, paddingTop: insets.top }}><Header title="Nothing playing" onBack={p.onBack} /></View>;
  const book = st.book;
  const coverView = cfg.playerView === 'cover';
  const pageTheme = resolveTheme(cfg.readTheme as ThemeId);
  const theme = coverView ? COVER_THEME : pageTheme;
  const font = cfg.readFontSize;
  const setFont = (f: (x: number) => number) => set({ readFontSize: f(font) });
  const ch = book.chapters[st.chapter];

  const Ctl = (q: { label: string; sub?: string; onPress: () => void; big?: boolean }) => (
    <Pressable onPress={q.onPress} hitSlop={8} style={({ pressed }) => ({ padding: 8, alignItems: 'center', minWidth: 56, opacity: pressed ? 0.5 : 1 })}>
      <Text style={{ color: q.big ? theme.heading : theme.panelText, fontSize: q.big ? 44 : 24, fontWeight: '700' }}>{q.label}</Text>
      {q.sub ? <Text style={{ color: theme.panelText, opacity: 0.6, fontSize: 11, marginTop: -2 }}>{q.sub}</Text> : null}
    </Pressable>
  );
  const Pill = (q: { label: string; onPress: () => void; onLongPress?: () => void; on?: boolean }) => (
    <Pressable onPress={q.onPress} onLongPress={q.onLongPress} style={{ paddingVertical: 6, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1, borderColor: theme.line, backgroundColor: q.on ? theme.wordBg : 'transparent' }}>
      <Text style={{ color: q.on ? theme.wordText : theme.panelText, fontSize: 13, fontWeight: '700' }}>{q.label}</Text>
    </Pressable>
  );

  const cycleRate = () => {
    const i = RATES.findIndex((r) => Math.abs(r - st.rate) < 0.01);
    void playback.setRate(RATES[(i + 1) % RATES.length]);
  };

  const bookLeft = secondsLeft(book, st.chapter, st.time) / (st.rate || 1);

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg, paddingTop: insets.top, paddingBottom: insets.bottom }}>
      {coverView ? <CoverBackdrop book={book} /> : null}
      <StatusBar style={theme.statusBar} />
      <Header
        title=""
        onBack={p.onBack}
        right={
          <View style={{ flexDirection: 'row', gap: 6 }}>
            <Pill label={coverView ? '¶ Page' : '▣ Cover'} onPress={() => set({ playerView: coverView ? 'page' : 'cover' })} />
            <Pill label="Aa" onPress={() => setShowLook(true)} on={showLook} />
            {!coverView ? (
              <>
                <Pill label="A−" onPress={() => setFont((f) => Math.max(15, f - 2))} />
                <Pill label="A+" onPress={() => setFont((f) => Math.min(34, f + 2))} />
              </>
            ) : null}
          </View>
        }
      />
      {!coverView ? (
        <View style={{ paddingHorizontal: cfg.readMargin ?? 22, marginTop: -6 }}>
          <Dim numberOfLines={1} style={{ color: theme.panelText, opacity: 0.6 }}>
            {book.title} · Chapter {st.chapter + 1} of {book.chapters.length}
          </Dim>
        </View>
      ) : null}

      {coverView ? (
        <CoverPane book={book} chapterTitle={ch?.title} chapter={st.chapter} onChapters={() => setShowChapters('chapters')} />
      ) : (
        <ReadAlong
          bookId={book.id}
          chapter={st.chapter}
          time={st.time}
          duration={st.duration}
          fontSize={font}
          fontFamily={fontFamily(cfg.readFont)}
          lineHeight={cfg.readLineHeight || 1.62}
          margin={cfg.readMargin ?? 22}
          theme={theme}
          onSeek={(t) => playback.seekTo(t)}
          version={ch?.chunksDone}
          onDoubleTap={(side) => playback.seekBy(side === 'left' ? -SKIP_SEC : SKIP_SEC)}
        />
      )}

      {st.waiting || st.live ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 6, paddingHorizontal: 18, gap: 8 }}>
          {st.waiting ? <ActivityIndicator color={theme.heading} size="small" /> : <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#FF453A' }} />}
          <Text style={{ color: theme.panelText, opacity: 0.85, fontSize: 13, fontWeight: '600' }} numberOfLines={2}>
            {st.waiting && (conv.books[book.id]?.state === 'waiting' || conv.books[book.id]?.state === 'error')
              ? conv.books[book.id]!.message
              : st.waiting
              ? st.time > 0 || ch?.chunksDone
                ? 'Catching up with the recording…'
                : 'Recording the first lines — it starts in a few seconds'
              : 'Live · recorded as you listen'}
          </Text>
        </View>
      ) : null}
      {showSleep ? <SleepPanel theme={pageTheme} onDone={() => setShowSleep(false)} /> : null}

      <View style={{ backgroundColor: theme.panel, borderTopWidth: coverView ? 0 : 1, borderColor: theme.line, paddingHorizontal: 18, paddingTop: 6, paddingBottom: 10 }}>
        {!coverView ? (
          <Pressable onPress={() => setShowChapters('chapters')} hitSlop={6}>
            <Text numberOfLines={1} style={{ color: theme.panelText, fontWeight: '700', marginTop: 4 }}>
              {ch?.title} <Text style={{ opacity: 0.55 }}>☰</Text>
            </Text>
          </Pressable>
        ) : null}
        <Scrubber time={st.time} duration={st.duration} color={theme.heading} track={theme.line} onSeek={(t) => playback.seekTo(t)} textColor={theme.panelText} rate={st.rate} />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
          <Ctl label="⏮" sub="chapter" onPress={() => playback.next(-1)} />
          <Ctl label="⟲" sub={`${SKIP_SEC}s`} onPress={() => playback.seekBy(-SKIP_SEC)} />
          <Ctl big label={st.playing ? '❚❚' : '▶'} onPress={() => playback.toggle()} />
          <Ctl label="⟳" sub={`${SKIP_SEC}s`} onPress={() => playback.seekBy(SKIP_SEC)} />
          <Ctl label="⏭" sub="chapter" onPress={() => playback.next(1)} />
        </View>
        <BookBar book={book} chapter={st.chapter} time={st.time} color={theme.heading} track={theme.line} />
        <Dim style={{ textAlign: 'center', fontSize: 11, marginTop: 4, color: theme.panelText, opacity: 0.6 }}>
          {Math.round(bookFraction(book, st.chapter, st.time) * 100)}% of the book · {formatSpan(bookLeft)} left{st.rate !== 1 ? ` at ${st.rate}×` : ''}
        </Dim>
        <View style={{ flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          <Pill label={`${st.rate}×`} onPress={cycleRate} on={st.rate !== 1} />
          <Pill label={st.sleepLabel ? `☾ ${st.sleepLabel}` : '☾ Sleep'} onPress={() => setShowSleep((v) => !v)} on={!!st.sleepLabel || showSleep} />
          <Pill label="🔖" onPress={() => void mark(false)} onLongPress={() => void mark(true)} />
          <Pill label="☰ Chapters" onPress={() => setShowChapters('chapters')} />
          <Pill label="✨ Ask" onPress={() => setExtra('ask')} />
          <Pill label="🎙" onPress={() => setExtra('podcast')} />
          <Pill label="↺ Recap" onPress={() => setExtra('recap')} />
          <Pill label="Text" onPress={() => p.openText(book.id, st.chapter)} />
        </View>
        {!coverView ? (
          <Dim style={{ textAlign: 'center', fontSize: 11, marginTop: 8, color: theme.panelText, opacity: 0.45 }}>Double-tap left or right of the page to jump {SKIP_SEC}s · tap a sentence to play from it</Dim>
        ) : null}
      </View>
      {cfg.readDim > 0 ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: '#000', opacity: cfg.readDim }} />
      ) : null}

      {toast ? (
        <Pressable
          onPress={() => {
            setNoteFor(toast.id);
            setToast(null);
          }}
          style={{ position: 'absolute', left: 16, right: 16, top: insets.top + 56, backgroundColor: 'rgba(28,28,30,0.96)', borderRadius: 14, padding: 12, flexDirection: 'row', alignItems: 'center' }}
        >
          <Text style={{ fontSize: 18, marginRight: 8 }}>🔖</Text>
          <Text numberOfLines={2} style={{ color: '#fff', flex: 1, fontSize: 13 }}>{toast.text}</Text>
          <Text style={{ color: '#FF9F0A', fontWeight: '800', marginLeft: 8 }}>Add note</Text>
        </Pressable>
      ) : null}
      {noteFor ? (
        <Prompt
          title="Note for this bookmark"
          multiline
          ok="Save"
          onDone={(t) => {
            const id = noteFor;
            setNoteFor(null);
            if (t) void playback.editBookmark(book.id, id, { note: t });
          }}
        />
      ) : null}
      {busyNote ? (
        <View style={{ position: 'absolute', left: 16, right: 16, top: insets.top + 56, backgroundColor: 'rgba(28,28,30,0.96)', borderRadius: 14, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <ActivityIndicator color="#FF9F0A" />
          <Text style={{ color: '#fff', flex: 1, fontSize: 13 }}>{busyNote}</Text>
        </View>
      ) : null}
      {extra === 'ask' ? <AskSheet book={book} onClose={() => setExtra(null)} /> : null}
      {extra === 'recap' ? <RecapSheet book={book} onClose={() => setExtra(null)} onContinue={() => playback.play()} /> : null}
      {extra === 'podcast' ? (
        <PodcastChoices
          book={book}
          chapter={st.chapter}
          onClose={() => setExtra(null)}
          onStatus={setBusyNote}
          onMade={(id) => void playback.listenNow(id, 0)}
        />
      ) : null}
      {showChapters ? <ChapterSheet book={book} current={st.chapter} theme={pageTheme} tab={showChapters} onTab={setShowChapters} onClose={() => setShowChapters(false)} /> : null}
      {showLook ? <LookSheet cfg={cfg} set={set} theme={pageTheme} onClose={() => setShowLook(false)} /> : null}
    </View>
  );
}

/** The blurred, darkened cover filling the screen behind the cover view. */
function CoverBackdrop({ book }: { book: Book }) {
  const uri = useMemo(() => coverUri(book), [book.id, book.cover, book.coverAt]);
  const [a, b] = coverColors(book.title);
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {uri ? (
        <Image source={{ uri }} blurRadius={40} style={StyleSheet.absoluteFill} resizeMode="cover" />
      ) : (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: a }]}>
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: '60%', backgroundColor: b, opacity: 0.7 }} />
        </View>
      )}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.55)' }]} />
    </View>
  );
}

function CoverPane(p: { book: Book; chapterTitle?: string; chapter: number; onChapters: () => void }) {
  const { width, height } = useWindowDimensions();
  const w = Math.min(width * 0.62, height * 0.28, 320);
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 }}>
      <Cover book={p.book} width={w} radius={10} />
      <Text numberOfLines={2} style={{ color: '#fff', fontSize: 22, fontWeight: '800', textAlign: 'center', marginTop: 22 }}>{p.book.title}</Text>
      {p.book.author ? <Text numberOfLines={1} style={{ color: 'rgba(255,255,255,0.7)', fontSize: 15, marginTop: 4 }}>{p.book.author}</Text> : null}
      <Pressable onPress={p.onChapters} hitSlop={8} style={{ marginTop: 14, paddingVertical: 6, paddingHorizontal: 14, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.12)' }}>
        <Text numberOfLines={1} style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>
          Ch {p.chapter + 1} of {p.book.chapters.length} · {p.chapterTitle} ☰
        </Text>
      </Pressable>
    </View>
  );
}

/** The chapter progress bar: tap or drag to move. Shows where you'll land while dragging. */
function Scrubber(p: { time: number; duration: number; color: string; track: string; textColor: string; rate: number; onSeek: (t: number) => void }) {
  const [w, setW] = useState(1);
  const [drag, setDrag] = useState<number | null>(null);
  const x0 = useRef(0);
  const at = (x: number) => Math.max(0, Math.min(1, x / w)) * p.duration;
  const shown = drag ?? p.time;
  const frac = p.duration ? Math.min(1, shown / p.duration) : 0;
  return (
    <View>
      <View
        onLayout={(e) => setW(e.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(e) => {
          x0.current = e.nativeEvent.locationX;
          setDrag(at(e.nativeEvent.locationX));
        }}
        onResponderMove={(e) => setDrag(at(e.nativeEvent.locationX))}
        onResponderRelease={(e) => {
          const t = at(e.nativeEvent.locationX);
          setDrag(null);
          p.onSeek(t);
        }}
        onResponderTerminate={() => setDrag(null)}
        style={{ paddingVertical: 12 }}
      >
        <View pointerEvents="none" style={{ height: drag !== null ? 8 : 5, borderRadius: 4, backgroundColor: p.track }}>
          <View style={{ height: '100%', borderRadius: 4, width: `${frac * 100}%`, backgroundColor: p.color }} />
        </View>
      </View>
      <View pointerEvents="none" style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: -6 }}>
        <Dim style={{ fontVariant: ['tabular-nums'], color: p.textColor, opacity: drag !== null ? 1 : 0.6 }}>{formatDuration(shown)}</Dim>
        <Dim style={{ fontVariant: ['tabular-nums'], color: p.textColor, opacity: 0.6 }}>-{formatDuration(Math.max(0, p.duration - shown) / (p.rate || 1))}</Dim>
      </View>
    </View>
  );
}

/** A thin bar for the whole book with a mark at each chapter start. */
function BookBar(p: { book: Book; chapter: number; time: number; color: string; track: string }) {
  const marks = useMemo(() => chapterMarks(p.book), [p.book]);
  const frac = bookFraction(p.book, p.chapter, p.time);
  return (
    <View style={{ height: 3, borderRadius: 2, backgroundColor: p.track, marginTop: 8, overflow: 'hidden' }}>
      <View style={{ height: 3, width: `${frac * 100}%`, backgroundColor: p.color, opacity: 0.85 }} />
      {marks.length < 120
        ? marks.map((m, i) => <View key={i} style={{ position: 'absolute', left: `${m * 100}%`, top: 0, bottom: 0, width: 1.5, backgroundColor: 'rgba(0,0,0,0.55)' }} />)
        : null}
    </View>
  );
}

/** Every chapter: jump to one, see what's recorded and how long each is. */
function ChapterSheet(p: { book: Book; current: number; theme: ReadTheme; tab: 'chapters' | 'marks'; onTab: (t: 'chapters' | 'marks') => void; onClose: () => void }) {
  const t = p.theme;
  const list = useRef<FlatList>(null);
  const go = async (i: number) => {
    p.onClose();
    try {
      await playback.listenNow(p.book.id, i, i === p.current ? undefined : 0); // not recorded yet: recorded now, plays in seconds
    } catch (e: any) {
      Alert.alert('Can’t play', e?.message || String(e));
    }
  };
  return (
    <Sheet onClose={p.onClose} bg={t.panel === 'transparent' ? '#141416' : t.panel} text={t.panelText} maxHeight="75%">
      <View style={{ flexDirection: 'row', gap: 18, marginBottom: 8 }}>
        {(['chapters', 'marks'] as const).map((k) => (
          <Pressable key={k} onPress={() => p.onTab(k)} hitSlop={8}>
            <Text style={{ color: t.panelText, opacity: p.tab === k ? 1 : 0.45, fontSize: 18, fontWeight: '800' }}>
              {k === 'chapters' ? 'Chapters' : `Bookmarks${p.book.bookmarks?.length ? ` · ${p.book.bookmarks.length}` : ''}`}
            </Text>
          </Pressable>
        ))}
      </View>
      {p.tab === 'marks' ? (
        <BookmarksList book={p.book} colors={{ text: t.panelText, dim: 0.6, line: t.line, accent: t.heading }} onGo={p.onClose} />
      ) : (
      <FlatList
        ref={list}
        data={p.book.chapters}
        keyExtractor={(c) => c.id}
        initialScrollIndex={Math.max(0, Math.min(p.book.chapters.length - 1, p.current - 2))}
        getItemLayout={(_, i) => ({ length: 54, offset: 54 * i, index: i })}
        renderItem={({ item: c, index: i }) => {
          const on = i === p.current;
          return (
            <Pressable onPress={() => void go(i)} style={({ pressed }) => ({ height: 54, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: t.line, opacity: pressed ? 0.5 : 1 })}>
              <Text style={{ width: 34, color: on ? t.heading : t.panelText, opacity: on ? 1 : 0.5, fontVariant: ['tabular-nums'], fontWeight: '700' }}>{i + 1}</Text>
              <Text numberOfLines={1} style={{ flex: 1, color: on ? t.heading : t.panelText, fontWeight: on ? '800' : '600', fontSize: 15 }}>{c.title}</Text>
              <Text style={{ color: t.panelText, opacity: 0.55, fontSize: 12, marginLeft: 8, fontVariant: ['tabular-nums'] }}>
                {c.status === 'done' ? formatDuration(c.durationSec || 0) : c.status === 'speaking' ? 'recording…' : 'tap to record & play'}
              </Text>
            </Pressable>
          );
        }}
      />
      )}
    </Sheet>
  );
}

/** Theme, font, spacing, margins and dimming for the reading page. */
function LookSheet(p: { cfg: Settings; set: (x: Partial<Settings>) => void; theme: ReadTheme; onClose: () => void }) {
  const { cfg, set, theme } = p;
  const Opt = (q: { label: string; on: boolean; onPress: () => void; family?: string }) => (
    <Pressable
      onPress={q.onPress}
      style={{ paddingVertical: 8, paddingHorizontal: 12, borderRadius: 12, borderWidth: q.on ? 2 : 1, borderColor: q.on ? theme.heading : theme.line, backgroundColor: q.on ? theme.sentenceBg : 'transparent' }}
    >
      <Text style={{ color: theme.panelText, fontWeight: '700', fontSize: 14, fontFamily: q.family }}>{q.label}</Text>
    </Pressable>
  );
  const H = ({ children }: { children: React.ReactNode }) => <Text style={{ color: theme.panelText, opacity: 0.7, fontWeight: '700', marginTop: 14, marginBottom: 8 }}>{children}</Text>;
  return (
    <Sheet onClose={p.onClose} bg={theme.panel} text={theme.panelText} scroll maxHeight="62%">
      <H>Reading theme</H>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {THEME_ORDER.map((id) => {
          const t = id === 'auto' ? resolveTheme('auto') : THEMES[id];
          const on = cfg.readTheme === id;
          return (
            <Pressable key={id} onPress={() => set({ readTheme: id })}
              style={{ paddingVertical: 8, paddingHorizontal: 12, borderRadius: 12, backgroundColor: t.bg, borderWidth: on ? 2 : 1, borderColor: on ? theme.heading : theme.line }}>
              <Text style={{ color: t.text, fontWeight: '700', fontSize: 13 }}>{themeLabel(id)}</Text>
            </Pressable>
          );
        })}
      </View>
      <H>Font</H>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {READ_FONTS.map((f) => <Opt key={f.id} label={f.label} family={f.family} on={(cfg.readFont || 'serif') === f.id} onPress={() => set({ readFont: f.id })} />)}
      </View>
      <Dim style={{ color: theme.panelText, opacity: 0.55, marginTop: 6 }}>{READ_FONTS.find((f) => f.id === (cfg.readFont || 'serif'))?.hint}</Dim>
      <H>Line spacing</H>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {LINE_HEIGHTS.map(([v, label]) => <Opt key={v} label={label} on={Math.abs((cfg.readLineHeight || 1.62) - v) < 0.01} onPress={() => set({ readLineHeight: v })} />)}
      </View>
      <H>Margins</H>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {MARGINS.map(([v, label]) => <Opt key={v} label={label} on={(cfg.readMargin ?? 22) === v} onPress={() => set({ readMargin: v })} />)}
      </View>
      <H>Text size {cfg.readFontSize}</H>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Opt label="A−" on={false} onPress={() => set({ readFontSize: Math.max(15, cfg.readFontSize - 2) })} />
        <Opt label="A+" on={false} onPress={() => set({ readFontSize: Math.min(34, cfg.readFontSize + 2) })} />
      </View>
      <H>Extra dimming {Math.round(cfg.readDim * 100)}%</H>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {[0, 0.2, 0.35, 0.5, 0.65].map((d) => <Opt key={d} label={d ? `${Math.round(d * 100)}%` : 'Off'} on={Math.abs(cfg.readDim - d) < 0.01} onPress={() => set({ readDim: d })} />)}
      </View>
      <H>“Previously…” recap when you come back after</H>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {[[0, 'Never'], [1, '1 day'], [3, '3 days'], [7, 'A week']].map(([d, label]) => (
          <Opt key={d} label={label as string} on={(cfg.recapDays ?? 3) === d} onPress={() => set({ recapDays: d as number })} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 14 }}>
        <Text style={{ color: theme.panelText, flex: 1 }}>Keep screen on while reading along</Text>
        <Switch value={cfg.keepAwake} onValueChange={(v) => set({ keepAwake: v })} trackColor={{ true: theme.heading }} />
      </View>
    </Sheet>
  );
}
