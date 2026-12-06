import React, { useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { fmtEta } from '../lib/background';
import { listenFraction, secondsLeft } from '../lib/bookStats';
import { formatDuration, formatSpan } from '../lib/bytes';
import { bookPercent, converter } from '../lib/converter';
import { ensureCover, redrawCover } from '../lib/covers';
import { importBook, importShared, importText, importUrl, pickBooks, pickMedia } from '../lib/importer';
import { importVideo, isVideoLink } from '../lib/video';
import * as Clipboard from 'expo-clipboard';
import type { ShareIntent } from 'expo-share-intent';
import { findUrl } from '../lib/web';
import { playback } from '../lib/playback';
import { deleteBook, loadSettings, saveSettings, updateBook } from '../lib/storage';
import { Book, Settings } from '../lib/types';
import { ConvertSheet } from './ConvertSheet';
import { RecapSheet } from './Companion';
import { needsRecap } from '../lib/companion';
import { Cover, Ring } from './Cover';
import { useBooks, useConverter, usePlayback } from './hooks';
import { Bar, Btn, C, Card, Chip, Choices, Dim, Glass, Header, Prompt } from './kit';

type Sort = Settings['librarySort'];
const SORTS: [Sort, string][] = [['recent', 'Recent'], ['title', 'Title'], ['progress', 'Progress']];

export function LibraryScreen(p: {
  openBook: (id: string) => void;
  openSettings: () => void;
  openQueue: () => void;
  openPlayer: () => void;
  incoming?: ShareIntent | null;
  onIncomingDone?: () => void;
}) {
  const [books, reload] = useBooks();
  const conv = useConverter();
  const play = usePlayback();
  const { width } = useWindowDimensions();
  const [status, setStatus] = useState<string | null>(null);
  const [convert, setConvert] = useState<string[] | null>(null);
  const [query, setQuery] = useState('');
  const [folder, setFolder] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>('recent');
  const [menu, setMenu] = useState<Book | null>(null);
  const [moving, setMoving] = useState<Book | null>(null);
  const [prompt, setPrompt] = useState<null | {
    title: string; message?: string; initial?: string; placeholder?: string; ok?: string; multiline?: boolean; url?: boolean; onDone: (t: string) => void;
  }>(null);
  const [adding, setAdding] = useState(false);

  const [recapDays, setRecapDays] = useState(3);
  const [recap, setRecap] = useState<Book | null>(null);
  useEffect(
    () =>
      void loadSettings().then((s) => {
        setSort(s.librarySort || 'recent');
        setRecapDays(s.recapDays ?? 3);
      }),
    []
  );
  // Give every book a cover (EPUB cover, PDF first page, or a drawn one), one at a time.
  useEffect(() => {
    let alive = true;
    void (async () => {
      for (const b of books) {
        if (!alive) return;
        if (!b.coverTried && !b.cover) await ensureCover(b).catch(() => {});
      }
    })();
    return () => {
      alive = false;
    };
  }, [books.length]);

  const chooseSort = async (s: Sort) => {
    setSort(s);
    const cfg = await loadSettings();
    await saveSettings({ ...cfg, librarySort: s });
  };

  const add = async () => {
    const assets = await pickBooks();
    const added: string[] = [];
    for (const a of assets) {
      try {
        setStatus(`Adding ${a.name}…`);
        const b = await importBook(a, (s) => setStatus(s));
        added.push(b.id);
        reload();
      } catch (e: any) {
        Alert.alert(`Couldn't add ${a.name}`, e?.message || String(e));
      }
    }
    setStatus(null);
    if (added.length) setConvert(added); // straight to "choose a voice & queue"
  };

  /** Runs an import with the status line showing, then offers the voice picker for what was added. */
  const run = async (label: string, fn: (onStatus: (s: string) => void) => Promise<{ added: Book[]; errors: string[] }>) => {
    setStatus(label);
    try {
      const r = await fn((s) => setStatus(s));
      reload();
      if (r.errors.length) Alert.alert(r.added.length ? 'Some couldn’t be added' : 'Couldn’t add that', r.errors.join('\n\n'));
      if (r.added.length) setConvert(r.added.map((b) => b.id));
    } finally {
      setStatus(null);
    }
  };
  const one = (fn: (onStatus: (s: string) => void) => Promise<Book>) => async (onStatus: (s: string) => void) => {
    try {
      return { added: [await fn(onStatus)], errors: [] };
    } catch (e: any) {
      return { added: [], errors: [e?.message || String(e)] };
    }
  };

  // Something shared from another app (Safari, Files, Chrome, Books…).
  useEffect(() => {
    if (!p.incoming) return;
    const share = p.incoming;
    p.onIncomingDone?.();
    void run('Adding what you shared…', (s) => importShared(share, s));
  }, [p.incoming]);

  const addLink = async () => {
    const clip = await Clipboard.getStringAsync().catch(() => '');
    setPrompt({
      title: 'Add a web page',
      message: 'The article on the page becomes a book you can listen to. Links straight to EPUB, PDF or Word files work too.',
      initial: findUrl(clip) || '',
      placeholder: 'https://…',
      ok: 'Add',
      url: true,
      onDone: (u) => void run('Opening the page…', one((s) => importUrl(u, s))),
    });
  };
  const addVideoLink = async () => {
    const clip = await Clipboard.getStringAsync().catch(() => '');
    const u = findUrl(clip);
    setPrompt({
      title: 'YouTube → audiobook',
      message: 'Gemini watches the video, splits it into chapters and writes out everything that’s said as a clean book — then it’s narrated in your chosen voice. Works best with talks, lectures, interviews and podcasts.',
      initial: u && isVideoLink(u) ? u : '',
      placeholder: 'https://youtube.com/watch?v=…',
      ok: 'Make the book',
      url: true,
      onDone: (link) => void run('Watching the video…', one((st) => importVideo({ url: link }, st))),
    });
  };
  const addVideoFile = async () => {
    const [a] = await pickMedia();
    if (!a) return;
    void run('Uploading the video…', one((st) => importVideo({ file: { uri: a.uri, name: a.name, mimeType: a.mimeType } }, st)));
  };
  const [videoMenu, setVideoMenu] = useState(false);

  const addText = async () => {
    const clip = await Clipboard.getStringAsync().catch(() => '');
    setPrompt({
      title: 'Paste text',
      message: 'An email, notes, a story… The first line becomes the title.',
      initial: clip && clip.length > 40 && !/^https?:\/\/\S+$/.test(clip.trim()) ? clip : '',
      placeholder: 'Paste or type here',
      ok: 'Add',
      multiline: true,
      onDone: (t) => void run('Adding the text…', one(() => importText(t))),
    });
  };

  const folders = useMemo(() => [...new Set(books.map((b) => b.folder).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b)), [books]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = books.filter(
      (b) => (!folder || b.folder === folder) && (!q || b.title.toLowerCase().includes(q) || (b.author || '').toLowerCase().includes(q))
    );
    const recent = (b: Book) => Math.max(b.lastPlayedAt || 0, b.addedAt);
    if (sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title));
    else if (sort === 'progress') list.sort((a, b) => listenFraction(b) - listenFraction(a) || recent(b) - recent(a));
    else list.sort((a, b) => recent(b) - recent(a));
    return list;
  }, [books, query, folder, sort]);

  // The book to pick up: the one in the player, else the last one you listened to.
  const current = useMemo(() => {
    const id = play.book?.id;
    const inPlayer = id ? books.find((b) => b.id === id) : undefined;
    if (inPlayer) return inPlayer;
    return [...books].filter((b) => b.lastPlayedAt && b.position).sort((a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0))[0];
  }, [books, play.book?.id]);

  const resume = async (b: Book, open = true) => {
    try {
      if (play.book?.id === b.id) playback.play();
      else await playback.resumeBook(b.id);
      if (open) p.openPlayer();
    } catch (e: any) {
      Alert.alert('Not ready yet', e?.message || String(e));
    }
  };

  const remove = (b: Book) =>
    Alert.alert('Delete book?', `“${b.title}” and all its audio will be removed from this phone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          converter.stop(b.id);
          if (playback.state.book?.id === b.id) playback.pause();
          deleteBook(b.id);
          reload();
        },
      },
    ]);

  const rename = (b: Book) =>
    setPrompt({
      title: 'Rename book',
      initial: b.title,
      ok: 'Save',
      onDone: async (t) => {
        const nb = await updateBook(b.id, { title: t });
        await redrawCover(nb);
      },
    });

  const moveTo = (b: Book, f: string | undefined) => void updateBook(b.id, { folder: f });

  const queued = conv.order.length;
  const active = Object.values(conv.books).filter((x) => x.state === 'recording' || x.state === 'reading');
  const cols = width >= 700 ? 5 : width >= 500 ? 4 : 3;
  const gap = 14;
  const cell = Math.floor((width - 32 - gap * (cols - 1)) / cols);

  return (
    <View style={{ flex: 1 }}>
      <Header
        title="Library"
        right={
          <>
            <Btn title={status ? '…' : '+ Add'} small disabled={!!status} onPress={() => setAdding(true)} />
            <Btn title={queued ? `Queue · ${queued}` : 'Queue'} kind="ghost" small onPress={p.openQueue} />
            <Btn title="⚙︎" kind="ghost" small onPress={p.openSettings} />
          </>
        }
      />
      <FlatList
        key={cols}
        numColumns={cols}
        columnWrapperStyle={{ gap }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 2, paddingBottom: 24 }}
        keyboardShouldPersistTaps="handled"
        data={shown}
        keyExtractor={(b) => b.id}
        ListHeaderComponent={
          <View style={{ marginBottom: 6 }}>
            {status ? (
              <Card>
                <Text style={{ color: C.text, fontWeight: '700' }}>{status}</Text>
              </Card>
            ) : null}
            {current && !query ? (
              <ContinueCard
                book={current}
                playing={play.book?.id === current.id && play.playing}
                onRecap={needsRecap(current, recapDays) ? () => setRecap(current) : undefined}
                onResume={() => (play.book?.id === current.id && play.playing ? playback.pause() : void resume(current, false))}
                onOpen={() => p.openBook(current.id)}
              />
            ) : null}
            {active.length ? (
              <Pressable onPress={p.openQueue}>
                <Glass style={{ padding: 12, marginBottom: 12 }}>
                  <Text style={{ color: C.text, fontWeight: '700' }}>Converting {active.length} book{active.length > 1 ? 's' : ''}</Text>
                  {active.map((a) => (
                    <Dim key={a.bookId} numberOfLines={1} style={{ marginTop: 2 }}>
                      {Math.floor(a.percent * 100)}% · {a.title}{a.eta ? ` · ~${fmtEta(a.eta)} left` : ''}
                    </Dim>
                  ))}
                </Glass>
              </Pressable>
            ) : null}
            {books.length ? (
              <>
                <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: C.card2, borderRadius: 12, paddingHorizontal: 12, marginBottom: 10, borderWidth: 1, borderColor: C.line }}>
                  <Text style={{ color: C.dim, fontSize: 15, marginRight: 6 }}>⌕</Text>
                  <TextInput
                    value={query}
                    onChangeText={setQuery}
                    placeholder="Search titles and authors"
                    placeholderTextColor="#666"
                    style={{ flex: 1, color: C.text, fontSize: 15, paddingVertical: 10 }}
                    returnKeyType="search"
                    clearButtonMode="while-editing"
                  />
                </View>
                {folders.length ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 2 }}>
                    <Chip label="All books" on={!folder} onPress={() => setFolder(null)} />
                    {folders.map((f) => (
                      <Chip key={f} label={`▤ ${f}`} on={folder === f} onPress={() => setFolder(folder === f ? null : f)} />
                    ))}
                  </ScrollView>
                ) : null}
                <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 6 }}>
                  <Dim style={{ marginRight: 8 }}>Sort</Dim>
                  {SORTS.map(([k, label]) => (
                    <Pressable key={k} onPress={() => void chooseSort(k)} hitSlop={6} style={{ marginRight: 14 }}>
                      <Text style={{ color: sort === k ? C.accent : C.dim, fontWeight: sort === k ? '800' : '600', fontSize: 13 }}>{label}</Text>
                    </Pressable>
                  ))}
                  <View style={{ flex: 1 }} />
                  <Dim>{shown.length} book{shown.length === 1 ? '' : 's'}</Dim>
                </View>
              </>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          books.length ? (
            <Dim style={{ textAlign: 'center', marginTop: 30 }}>No books match.</Dim>
          ) : (
            <Card>
              <Text style={{ color: C.text, fontSize: 16, fontWeight: '700', marginBottom: 6 }}>Your library is empty</Text>
              <Dim>Add books (EPUB, PDF, Word, text, web pages), choose a voice, and they’ll convert in the background — even with the app closed. The audio stays on your phone.</Dim>
              <Btn title="+  Add books" style={{ marginTop: 14 }} onPress={() => setAdding(true)} />
            </Card>
          )
        }
        renderItem={({ item: b }) => {
          const pr = conv.books[b.id];
          const converting = pr && pr.state !== 'done';
          const done = b.chapters.filter((c) => c.status === 'done').length;
          const listened = listenFraction(b);
          return (
            <Pressable onPress={() => p.openBook(b.id)} onLongPress={() => setMenu(b)} style={({ pressed }) => ({ width: cell, marginBottom: 18, opacity: pressed ? 0.7 : 1 })}>
              <View>
                <Cover book={b} width={cell} />
                {converting ? (
                  <View style={{ position: 'absolute', right: 5, bottom: 5 }}>
                    <Ring value={pr.percent} color={pr.state === 'error' ? C.red : C.accent} size={34} label={`${Math.floor(pr.percent * 100)}`} />
                  </View>
                ) : listened > 0.005 ? (
                  <View style={{ position: 'absolute', right: 5, bottom: 5 }}>
                    <Ring value={listened} color={listened > 0.98 ? C.green : C.text} size={26} />
                  </View>
                ) : null}
                {play.book?.id === b.id && play.playing ? (
                  <View style={{ position: 'absolute', left: 6, top: 6, backgroundColor: C.accent, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 }}>
                    <Text style={{ color: C.onAccent, fontSize: 10, fontWeight: '800' }}>PLAYING</Text>
                  </View>
                ) : null}
              </View>
              <Text numberOfLines={2} style={{ color: C.text, fontSize: 13, fontWeight: '700', marginTop: 7 }}>{b.title}</Text>
              <Dim numberOfLines={1} style={{ fontSize: 11, marginTop: 1 }}>
                {converting ? pr.message : done < b.chapters.length ? `${done}/${b.chapters.length} recorded` : b.author || formatDuration(b.chapters.reduce((s, c) => s + (c.durationSec || 0), 0))}
              </Dim>
            </Pressable>
          );
        }}
      />
      {adding ? (
        <Choices
          title="Add to your library"
          onClose={() => setAdding(false)}
          options={[
            { label: '📄  Files', hint: 'EPUB · PDF · Word · TXT · HTML · Markdown — several at once', onPress: () => void add() },
            { label: '🔗  Web page link', hint: 'Articles, blog posts, stories — or a link to a book file', onPress: () => void addLink() },
            { label: '✎  Paste text', hint: 'Anything you’ve copied', onPress: () => void addText() },
            { label: '🎬  Video → audiobook', hint: 'A YouTube link, or a video / audio file — AI writes it out as a book', onPress: () => setVideoMenu(true) },
            { label: '↗  From other apps', hint: 'In Safari, Chrome, Files or Mail tap Share ▸ BookVoice', onPress: () => Alert.alert('Share to BookVoice', 'In any app, tap Share and choose BookVoice (on iPhone, tap “More” the first time to add it). Web pages, selected text and book files all work.') },
          ]}
        />
      ) : null}
      {videoMenu ? (
        <Choices
          title="Video → audiobook"
          onClose={() => setVideoMenu(false)}
          options={[
            { label: '▶  YouTube link', hint: 'Talks, lectures, interviews, podcasts, audiobook uploads', onPress: () => void addVideoLink() },
            { label: '🎞  Video or audio file', hint: 'From your phone — recordings, lectures, voice memos', onPress: () => void addVideoFile() },
          ]}
        />
      ) : null}
      {menu ? (
        <Choices
          title={menu.title}
          onClose={() => setMenu(null)}
          options={[
            { label: menu.position ? '▶  Continue listening' : '▶  Listen now', hint: menu.chapters.every((c) => c.status === 'done') ? undefined : 'Starts in seconds — the rest records while you listen', onPress: () => void resume(menu) },
            { label: converter.isQueued(menu.id) ? 'Change voice' : bookPercent(menu) >= 1 ? 'Re-record with another voice' : 'Convert to audio', onPress: () => setConvert([menu.id]) },
            { label: 'Rename', onPress: () => rename(menu) },
            { label: menu.folder ? `Move from “${menu.folder}”` : 'Move to folder', onPress: () => setMoving(menu) },
            { label: 'Delete book', danger: true, onPress: () => remove(menu) },
          ]}
        />
      ) : null}
      {moving ? (
        <Choices
          title="Move to folder"
          onClose={() => setMoving(null)}
          options={[
            ...folders.filter((f) => f !== moving.folder).map((f) => ({ label: `▤ ${f}`, onPress: () => moveTo(moving, f) })),
            { label: '＋ New folder…', onPress: () => setPrompt({ title: 'New folder', placeholder: 'e.g. Punjabi, To read, Finished', ok: 'Create', onDone: (t) => moveTo(moving, t) }) },
            ...(moving.folder ? [{ label: 'Take out of folder', onPress: () => moveTo(moving, undefined) }] : []),
          ]}
        />
      ) : null}
      {prompt ? (
        <Prompt
          title={prompt.title}
          message={prompt.message}
          multiline={prompt.multiline}
          keyboardType={prompt.url ? 'url' : undefined}
          initial={prompt.initial}
          placeholder={prompt.placeholder}
          ok={prompt.ok}
          onDone={(t) => {
            const pr = prompt;
            setPrompt(null);
            if (t) pr.onDone(t);
          }}
        />
      ) : null}
      {convert ? <ConvertSheet bookIds={convert} onClose={() => setConvert(null)} /> : null}
      {recap ? <RecapSheet book={recap} onClose={() => setRecap(null)} onContinue={() => void resume(recap, false)} /> : null}
    </View>
  );
}

/** The big "pick up where you left off" card at the top of the library. */
function ContinueCard(p: { book: Book; playing: boolean; onResume: () => void; onOpen: () => void; onRecap?: () => void }) {
  const b = p.book;
  const ch = b.position?.chapter ?? 0;
  const left = secondsLeft(b);
  const frac = listenFraction(b);
  return (
    <Pressable onPress={p.onOpen}>
      <Glass style={{ padding: 12, marginBottom: 12, flexDirection: 'row', alignItems: 'center' }}>
        <Cover book={b} width={62} />
        <View style={{ flex: 1, marginLeft: 12 }}>
          <Dim style={{ fontSize: 11, fontWeight: '800', letterSpacing: 0.6, color: C.accent }}>{p.playing ? 'NOW PLAYING' : 'CONTINUE LISTENING'}</Dim>
          <Text numberOfLines={2} style={{ color: C.text, fontSize: 16, fontWeight: '800', marginTop: 2 }}>{b.title}</Text>
          <Dim numberOfLines={1} style={{ marginTop: 2, marginBottom: 8 }}>
            Chapter {ch + 1} of {b.chapters.length}{left > 60 ? ` · ${formatSpan(left)} left` : ''}
          </Dim>
          <Bar value={frac} />
          {p.onRecap ? (
            <Pressable onPress={p.onRecap} hitSlop={8} style={{ marginTop: 8 }}>
              <Text style={{ color: C.accent, fontWeight: '700', fontSize: 13 }}>↺ Previously… hear a quick recap</Text>
            </Pressable>
          ) : null}
        </View>
        <Pressable onPress={p.onResume} hitSlop={10} style={{ marginLeft: 12, width: 50, height: 50, borderRadius: 25, backgroundColor: C.accent, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: C.onAccent, fontSize: 20, fontWeight: '900', marginLeft: p.playing ? 0 : 3 }}>{p.playing ? '❚❚' : '▶'}</Text>
        </Pressable>
      </Glass>
    </Pressable>
  );
}
