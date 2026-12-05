import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, type ScrollViewInstance, Switch, Text, TextInput, View } from 'react-native';
import { Answer, askBook, findQuote, makePodcast, recapBook, sayAloud, stopSaying } from '../lib/companion';
import { playback } from '../lib/playback';
import { Book } from '../lib/types';
import { Btn, C, Choices, Dim, Sheet } from './kit';

type Turn = { q: string; a?: Answer; error?: string };

/** Ask the book anything — by typing, or with the keyboard's mic for voice. */
export function AskSheet(p: { book: Book; onClose: () => void; onListen?: () => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [whole, setWhole] = useState(false);
  const scroll = useRef<ScrollViewInstance>(null);
  useEffect(() => () => stopSaying(), []);

  const send = async (question = q.trim()) => {
    if (!question || busy) return;
    setQ('');
    setBusy(true);
    const history = turns.filter((t) => t.a).map((t) => ({ q: t.q, a: t.a!.answer }));
    setTurns((x) => [...x, { q: question }]);
    try {
      const a = await askBook(p.book, question, history, whole);
      setTurns((x) => x.map((t, i) => (i === x.length - 1 ? { ...t, a } : t)));
    } catch (e: any) {
      setTurns((x) => x.map((t, i) => (i === x.length - 1 ? { ...t, error: e?.message || String(e) } : t)));
    } finally {
      setBusy(false);
      setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 120);
    }
  };

  const hear = async (text: string) => {
    try {
      await sayAloud(p.book, text);
    } catch (e: any) {
      Alert.alert('Couldn’t read it aloud', e?.message || String(e));
    }
  };

  const jump = async (quote: string, chapter?: string) => {
    const at = await findQuote(p.book, quote, chapter);
    if (!at) return Alert.alert('Not found in the audio', 'That part may not be recorded yet.');
    stopSaying();
    p.onClose();
    await playback.goTo(p.book.id, at.chapter, Math.max(0, at.time - 0.5));
    p.onListen?.();
  };

  const starters = ['Who’s who so far?', 'What just happened?', 'Explain that last part simply', 'What should I remember?'];
  return (
    <Sheet title={`Ask “${p.book.title.slice(0, 40)}”`} onClose={() => { stopSaying(); p.onClose(); }} maxHeight="90%">
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}>
        <Dim style={{ flex: 1 }}>{whole ? 'Using the whole book (may spoil the ending)' : 'Only what you’ve heard so far — no spoilers'}</Dim>
        <Switch value={whole} onValueChange={setWhole} trackColor={{ true: C.accent }} />
      </View>
      <ScrollView ref={scroll} style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled">
        {!turns.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginVertical: 6 }}>
            {starters.map((x) => (
              <Pressable key={x} onPress={() => void send(x)} style={{ paddingVertical: 8, paddingHorizontal: 12, borderRadius: 14, backgroundColor: C.card2, borderWidth: 1, borderColor: C.line }}>
                <Text style={{ color: C.text, fontSize: 13, fontWeight: '600' }}>{x}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {turns.map((t, i) => (
          <View key={i} style={{ marginBottom: 14 }}>
            <Text style={{ color: C.accent, fontWeight: '800', marginBottom: 4 }}>{t.q}</Text>
            {t.a ? (
              <>
                <Text style={{ color: C.text, fontSize: 15, lineHeight: 22 }}>{t.a.answer}</Text>
                {(t.a.quotes || []).map((x, k) => (
                  <Pressable key={k} onPress={() => void jump(x.text, x.chapter)} style={{ marginTop: 6, borderLeftWidth: 3, borderColor: C.accent, paddingLeft: 10 }}>
                    <Text style={{ color: C.text, fontStyle: 'italic', opacity: 0.85 }}>“{x.text}”</Text>
                    <Dim style={{ fontSize: 11 }}>{x.chapter ? `${x.chapter} · ` : ''}tap to hear it in the book</Dim>
                  </Pressable>
                ))}
                <Pressable onPress={() => void hear(t.a!.answer)} hitSlop={6} style={{ marginTop: 8 }}>
                  <Text style={{ color: C.accent, fontWeight: '700' }}>🔊 Read the answer aloud</Text>
                </Pressable>
              </>
            ) : t.error ? (
              <Text style={{ color: C.red }}>{t.error}</Text>
            ) : (
              <ActivityIndicator color={C.accent} style={{ alignSelf: 'flex-start' }} />
            )}
          </View>
        ))}
      </ScrollView>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8, alignItems: 'flex-end' }}>
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Ask anything — or tap the keyboard’s 🎤"
          placeholderTextColor="#666"
          multiline
          style={{ flex: 1, backgroundColor: C.card2, color: C.text, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, maxHeight: 110, fontSize: 15, borderWidth: 1, borderColor: C.line }}
        />
        <Btn title="Ask" busy={busy} disabled={!q.trim()} onPress={() => void send()} />
      </View>
    </Sheet>
  );
}

/** "Previously…" — a short recap you can read or hear before carrying on. */
export function RecapSheet(p: { book: Book; onClose: () => void; onContinue: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saying, setSaying] = useState(false);
  useEffect(() => {
    let alive = true;
    recapBook(p.book)
      .then((t) => alive && setText(t))
      .catch((e) => alive && setErr(e?.message || String(e)));
    return () => {
      alive = false;
      stopSaying();
    };
  }, [p.book.id]);
  const hear = async () => {
    if (!text) return;
    setSaying(true);
    try {
      await sayAloud(p.book, text);
    } catch (e: any) {
      Alert.alert('Couldn’t read it aloud', e?.message || String(e));
    } finally {
      setSaying(false);
    }
  };
  return (
    <Sheet title="Previously…" onClose={p.onClose} scroll maxHeight="80%">
      {text ? (
        <>
          <Text style={{ color: C.text, fontSize: 16, lineHeight: 25 }}>{text}</Text>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
            <Btn kind="ghost" style={{ flex: 1 }} title="🔊 Hear it" busy={saying} onPress={() => void hear()} />
            <Btn
              style={{ flex: 1 }}
              title="▶ Carry on"
              onPress={() => {
                stopSaying();
                p.onClose();
                p.onContinue();
              }}
            />
          </View>
        </>
      ) : err ? (
        <Text style={{ color: C.red }}>{err}</Text>
      ) : (
        <View style={{ alignItems: 'center', paddingVertical: 24 }}>
          <ActivityIndicator color={C.accent} />
          <Dim style={{ marginTop: 10 }}>Remembering where you were…</Dim>
        </View>
      )}
    </Sheet>
  );
}

/** Make a two-host podcast episode about a chapter or the whole book. */
export function PodcastChoices(p: { book: Book; chapter: number; onClose: () => void; onMade: (id: string) => void; onStatus: (s: string | null) => void }) {
  const go = async (which: number | 'book') => {
    try {
      const ep = await makePodcast(p.book, which, (s) => p.onStatus(s));
      p.onStatus(null);
      p.onMade(ep.id);
    } catch (e: any) {
      p.onStatus(null);
      Alert.alert('Couldn’t make the episode', e?.message || String(e));
    }
  };
  const ch = p.book.chapters[p.chapter];
  return (
    <Choices
      title="🎙 Podcast"
      onClose={p.onClose}
      options={[
        ...(ch ? [{ label: `About this chapter`, hint: `${ch.title} · ~10 min, two hosts, no spoilers past it`, onPress: () => void go(p.chapter) }] : []),
        { label: 'About the whole book', hint: '~15 min, the big ideas and favourite moments', onPress: () => void go('book') },
      ]}
    />
  );
}
