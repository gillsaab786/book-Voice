import { Platform } from 'react-native';
import { ReadFont } from '../lib/types';

/** Reading fonts: the phone's serif, plus three bundled open-licence fonts (loaded in App.tsx). */
export const READ_FONTS: { id: ReadFont; label: string; family: string | undefined; hint: string }[] = [
  { id: 'serif', label: 'Serif', family: Platform.select({ ios: 'Georgia', android: 'serif', default: undefined }), hint: 'Classic book page' },
  { id: 'sans', label: 'Sans', family: 'BVSans', hint: 'Clean and modern (Inter)' },
  { id: 'atkinson', label: 'Hyperlegible', family: 'BVAtkinson', hint: 'Made for low vision (Atkinson Hyperlegible)' },
  { id: 'dyslexic', label: 'Dyslexic', family: 'BVDyslexic', hint: 'Weighted letters (OpenDyslexic)' },
];

export const fontFamily = (id: ReadFont | undefined) => (READ_FONTS.find((f) => f.id === id) || READ_FONTS[0]).family;

export const LINE_HEIGHTS: [number, string][] = [[1.4, 'Tight'], [1.62, 'Normal'], [1.85, 'Loose'], [2.1, 'Airy']];
export const MARGINS: [number, string][] = [[12, 'Narrow'], [22, 'Normal'], [34, 'Wide']];
