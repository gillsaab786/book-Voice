import React, { useMemo } from 'react';
import { Image, Platform, Text, View, ViewStyle } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { coverColors, coverUri } from '../lib/covers';
import { Book } from '../lib/types';

const SERIF = Platform.select({ ios: 'Georgia', android: 'serif', default: undefined });

/** A book's cover at any size (2:3). Books without a picture get a drawn one from their title. */
export function Cover(p: { book: Pick<Book, 'id' | 'title' | 'author' | 'cover' | 'coverAt'>; width: number; radius?: number; style?: ViewStyle }) {
  const { book, width } = p;
  const h = Math.round(width * 1.5);
  const r = p.radius ?? Math.max(4, Math.round(width * 0.05));
  const uri = useMemo(() => coverUri(book), [book.id, book.cover, book.coverAt]);
  const [a, b] = coverColors(book.title);
  const id = `g${book.id.replace(/[^a-z0-9]/gi, '')}`;
  return (
    <View
      style={[
        { width, height: h, borderRadius: r, overflow: 'hidden', backgroundColor: '#1C1C1F' },
        { shadowColor: '#000', shadowOpacity: 0.45, shadowRadius: 8, shadowOffset: { width: 0, height: 4 }, elevation: 4 },
        p.style,
      ]}
    >
      {uri ? (
        <Image source={{ uri: book.coverAt ? `${uri}?v=${book.coverAt}` : uri }} style={{ width, height: h }} resizeMode="cover" />
      ) : (
        <>
          <Svg width={width} height={h} style={{ position: 'absolute' }}>
            <Defs>
              <LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">
                <Stop offset="0" stopColor={a} />
                <Stop offset="1" stopColor={b} />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width={width} height={h} fill={`url(#${id})`} />
            <Circle cx={width * 0.85} cy={h * 0.12} r={width * 0.45} fill="#FFFFFF" opacity={0.06} />
          </Svg>
          <View style={{ flex: 1, padding: width * 0.09, justifyContent: 'space-between' }}>
            <Text numberOfLines={5} style={{ color: '#fff', fontFamily: SERIF, fontWeight: '700', fontSize: Math.max(9, width * 0.12), lineHeight: Math.max(11, width * 0.145) }}>
              {book.title}
            </Text>
            {book.author && width > 70 ? (
              <Text numberOfLines={2} style={{ color: 'rgba(255,255,255,0.8)', fontWeight: '600', fontSize: Math.max(8, width * 0.065) }}>{book.author}</Text>
            ) : null}
          </View>
        </>
      )}
      {/* a soft spine edge, like a real book */}
      <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: Math.max(2, width * 0.03), backgroundColor: 'rgba(255,255,255,0.10)' }} />
    </View>
  );
}

/** A small progress ring (0..1), drawn over a cover's corner. */
export function Ring(p: { value: number; size?: number; color: string; label?: string }) {
  const s = p.size ?? 30;
  const sw = 3;
  const rr = (s - sw) / 2;
  const c = 2 * Math.PI * rr;
  const v = Math.max(0, Math.min(1, p.value));
  return (
    <View style={{ width: s, height: s, alignItems: 'center', justifyContent: 'center', borderRadius: s / 2, backgroundColor: 'rgba(0,0,0,0.62)' }}>
      <Svg width={s} height={s} style={{ position: 'absolute' }}>
        <Circle cx={s / 2} cy={s / 2} r={rr} stroke="rgba(255,255,255,0.18)" strokeWidth={sw} fill="none" />
        <Circle
          cx={s / 2}
          cy={s / 2}
          r={rr}
          stroke={p.color}
          strokeWidth={sw}
          fill="none"
          strokeDasharray={`${c * v} ${c}`}
          strokeLinecap="round"
          transform={`rotate(-90 ${s / 2} ${s / 2})`}
        />
      </Svg>
      {p.label ? <Text style={{ color: '#fff', fontSize: s * 0.3, fontWeight: '800' }}>{p.label}</Text> : null}
    </View>
  );
}
