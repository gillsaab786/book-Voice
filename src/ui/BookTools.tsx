import React, { useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { formatDuration } from '../lib/bytes';
import { playback } from '../lib/playback';
import { suggestPronunciations } from '../lib/pronounce';
import { castBook } from '../lib/cast';
import { profileFromSettings } from '../lib/speech';
import { loadSettings } from '../lib/storage';
import { updateBook } from '../lib/storage';
import { Book, Bookmark, CastMember, PREBUILT_VOICES, Pronunciation, VOICE_GENDER } from '../lib/types';
import { Btn, C, Choices, Dim, Prompt, Sheet } from './kit';

type Colors = { text: string; dim: number; line: string; accent: string };

/** Your bookmarks and notes for a book: tap to jump there, long-press to edit or delete. */
export function BookmarksList(p: { book: Book; colors?: Colors; onGo?: () => void }) {
  const c = p.colors || { text: C.text, dim: 0.6, line: C.line, accent: C.accent };
  const [menu, setMenu] = useState<Bookmark | null>(null);
  const [edit, setEdit] = useState<Bookmark | null>(null);
  const list = [...(p.book.bookmarks || [])].sort((a, b) => a.chapter - b.chapter || a.time - b.time);
  const share = () => {
    const lines = list.map((m) => {
      const ch = p.book.chapters[m.chapter]?.title || `Chapter ${m.chapter + 1}`;
      return `• ${ch} · ${formatDuration(m.time)}${m.text ? `\n  “${m.text}”` : ''}${m.note ? `\n  Note: ${m.note}` : ''}`;
    });
    void Share.share({ message: `${p.book.title}${p.book.author ? ` — ${p.book.author}` : ''}\n\n${lines.join('\n\n')}` });
  };
  if (!list.length)
    return (
      <Dim style={{ color: c.text, opacity: c.dim, paddingVertical: 20, textAlign: 'center' }}>
        No bookmarks yet. Tap 🔖 while listening to mark a moment — long-press it to add a note.
      </Dim>
    );
  return (
    <View style={{ flexShrink: 1 }}>
      <FlatList
        data={list}
        keyExtractor={(m) => m.id}
        renderItem={({ item: m }) => (
          <Pressable
            onPress={() => {
              p.onGo?.();
              void playback.goTo(p.book.id, m.chapter, m.time);
            }}
            onLongPress={() => setMenu(m)}
            style={({ pressed }) => ({ paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line, opacity: pressed ? 0.5 : 1 })}
          >
            <Text style={{ color: c.accent, fontWeight: '800', fontSize: 12 }}>
              🔖 Ch {m.chapter + 1} · {formatDuration(m.time)} <Text style={{ color: c.text, opacity: c.dim, fontWeight: '600' }}>{p.book.chapters[m.chapter]?.title}</Text>
            </Text>
            {m.text ? <Text numberOfLines={3} style={{ color: c.text, fontStyle: 'italic', marginTop: 3 }}>“{m.text}”</Text> : null}
            {m.note ? <Text style={{ color: c.text, fontWeight: '700', marginTop: 3 }}>✎ {m.note}</Text> : null}
          </Pressable>
        )}
      />
      <Btn small kind="ghost" title="Share all notes" style={{ marginTop: 10 }} onPress={share} />
      {menu ? (
        <Choices
          title="Bookmark"
          onClose={() => setMenu(null)}
          options={[
            { label: menu.note ? 'Edit note' : 'Add a note', onPress: () => setEdit(menu) },
            { label: 'Delete bookmark', danger: true, onPress: () => void playback.editBookmark(p.book.id, menu.id, null) },
          ]}
        />
      ) : null}
      {edit ? (
        <Prompt
          title="Note"
          initial={edit.note}
          multiline
          ok="Save"
          onDone={(t) => {
            const e = edit;
            setEdit(null);
            if (t !== null) void playback.editBookmark(p.book.id, e.id, { note: t });
          }}
        />
      ) : null}
    </View>
  );
}

/** How names and words should be said in this book (applied when chapters are recorded). */
export function PronounceSheet(p: { book: Book; onClose: () => void }) {
  const [list, setList] = useState<Pronunciation[]>(p.book.pronounce || []);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const save = (l: Pronunciation[]) => {
    setList(l);
    void updateBook(p.book.id, { pronounce: l });
  };
  const add = () => {
    if (!from.trim() || !to.trim()) return;
    save([...list.filter((x) => x.from.toLowerCase() !== from.trim().toLowerCase()), { from: from.trim(), to: to.trim() }]);
    setFrom('');
    setTo('');
  };
  const suggest = async () => {
    setBusy(true);
    try {
      const found = await suggestPronunciations({ ...p.book, pronounce: list });
      if (!found.length) Alert.alert('Nothing to add', 'AI didn’t find names that are likely to be misread.');
      else save([...list, ...found]);
    } catch (e: any) {
      Alert.alert('Couldn’t suggest', e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };
  const input = { flex: 1, backgroundColor: C.card2, color: C.text, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 9, borderWidth: 1, borderColor: C.line, fontSize: 15 } as const;
  return (
    <Sheet title="Pronunciations" onClose={p.onClose} maxHeight="85%">
      <Dim style={{ marginBottom: 10 }}>
        Teach the voice how to say names and words in this book. Applies to chapters recorded from now on — long-press a chapter ▸ Re-record to hear a change.
      </Dim>
      <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }}>
        <TextInput value={from} onChangeText={setFrom} placeholder="Written as (Siobhan)" placeholderTextColor="#666" style={input} autoCorrect={false} />
        <TextInput value={to} onChangeText={setTo} placeholder="Say it like (shi-VAWN)" placeholderTextColor="#666" style={input} autoCorrect={false} onSubmitEditing={add} />
      </View>
      <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
        <Btn small title="Add" style={{ flex: 1 }} disabled={!from.trim() || !to.trim()} onPress={add} />
        <Btn small kind="ghost" title={busy ? 'Reading the book…' : '✨ Find names with AI'} style={{ flex: 2 }} disabled={busy} onPress={() => void suggest()} />
      </View>
      {busy ? <ActivityIndicator color={C.accent} style={{ marginVertical: 8 }} /> : null}
      <FlatList
        data={list}
        keyExtractor={(x) => x.from}
        style={{ flexShrink: 1 }}
        ListEmptyComponent={<Dim style={{ textAlign: 'center', paddingVertical: 14 }}>No pronunciations yet.</Dim>}
        renderItem={({ item: x }) => (
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: C.line }}>
            <Text style={{ color: C.text, fontWeight: '700', flex: 1 }} numberOfLines={1}>{x.from}</Text>
            <Text style={{ color: C.dim, marginHorizontal: 8 }}>→</Text>
            <Text style={{ color: C.accent, flex: 1 }} numberOfLines={1}>{x.to}</Text>
            <Pressable hitSlop={10} onPress={() => save(list.filter((y) => y !== x))} style={{ paddingLeft: 12 }}>
              <Text style={{ color: C.red, fontSize: 16 }}>✕</Text>
            </Pressable>
          </View>
        )}
      />
    </Sheet>
  );
}

/** Full cast: who plays whom. Tap a character to give them another voice. */
export function CastSheet(p: { book: Book; onClose: () => void }) {
  const [cast, setCast] = useState<CastMember[]>(p.book.cast || []);
  const [pick, setPick] = useState<CastMember | null>(null);
  const [busy, setBusy] = useState(false);
  const desc = Object.fromEntries(PREBUILT_VOICES);
  const save = (c: CastMember[]) => {
    setCast(c);
    void updateBook(p.book.id, { cast: c });
  };
  const recast = async () => {
    setBusy(true);
    try {
      const s = await loadSettings();
      const c = await castBook({ ...p.book, cast: undefined }, p.book.profile || profileFromSettings(s));
      if (!c.length) Alert.alert('No characters found', 'The book’s text isn’t on the phone yet, or nobody speaks in the first chapters.');
      setCast(c);
    } catch (e: any) {
      Alert.alert('Couldn’t cast the book', e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title="🎭 Cast" onClose={p.onClose} maxHeight="85%">
      <Dim style={{ marginBottom: 10 }}>
        {p.book.profile?.cast
          ? 'Each character speaks in their own voice. Changes apply to chapters recorded from now on.'
          : 'Turn on Full cast in this book’s voice settings (Change voice) to use these voices.'}
      </Dim>
      <FlatList
        data={cast}
        keyExtractor={(m) => m.name}
        style={{ flexShrink: 1 }}
        ListEmptyComponent={<Dim style={{ textAlign: 'center', paddingVertical: 14 }}>No cast yet — AI casts the book when it starts converting with Full cast on.</Dim>}
        renderItem={({ item: m }) => (
          <Pressable onPress={() => setPick(m)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: C.line, opacity: pressed ? 0.5 : 1 })}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>{m.name}</Text>
              <Dim numberOfLines={1}>{[m.gender !== 'other' ? m.gender : '', m.age, m.traits].filter(Boolean).join(' · ')}</Dim>
            </View>
            <Text style={{ color: C.accent, fontWeight: '700' }}>{m.voice} ›</Text>
          </Pressable>
        )}
      />
      <Btn small kind="ghost" title={busy ? 'Reading the book…' : '✨ Cast again with AI'} disabled={busy} style={{ marginTop: 10 }} onPress={() => void recast()} />
      {pick ? (
        <Choices
          title={`Voice for ${pick.name}`}
          onClose={() => setPick(null)}
          options={Object.keys(VOICE_GENDER)
            .sort((a, b) => Number(VOICE_GENDER[b] === pick.gender) - Number(VOICE_GENDER[a] === pick.gender))
            .map((v) => ({
              label: `${v === pick.voice ? '✓ ' : ''}${v}`,
              hint: `${VOICE_GENDER[v]} · ${desc[v] || ''}${cast.some((c) => c.voice === v && c.name !== pick.name) ? ' · also plays ' + cast.find((c) => c.voice === v)!.name : ''}`,
              onPress: () => save(cast.map((c) => (c.name === pick.name ? { ...c, voice: v } : c))),
            }))}
        />
      ) : null}
    </Sheet>
  );
}
