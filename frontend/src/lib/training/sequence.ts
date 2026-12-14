// Koch starts with two characters, then introduces one per lesson.
export const LESSONS = ['KM', ...'RSUAPTLOWI.NJEF0Y,VG5/Q9ZH38B?427C1D6X'];

export const MORSE: Record<string, string> = {
  A: '.-',
  B: '-...',
  C: '-.-.',
  D: '-..',
  E: '.',
  F: '..-.',
  G: '--.',
  H: '....',
  I: '..',
  J: '.---',
  K: '-.-',
  L: '.-..',
  M: '--',
  N: '-.',
  O: '---',
  P: '.--.',
  Q: '--.-',
  R: '.-.',
  S: '...',
  T: '-',
  U: '..-',
  V: '...-',
  W: '.--',
  X: '-..-',
  Y: '-.--',
  Z: '--..',
  '0': '-----',
  '1': '.----',
  '2': '..---',
  '3': '...--',
  '4': '....-',
  '5': '.....',
  '6': '-....',
  '7': '--...',
  '8': '---..',
  '9': '----.',
  // Punctuation
  '.': '.-.-.-',
  ',': '--..--',
  '/': '-..-.',
  '?': '..--..'
};

/** The cumulative character set a lesson teaches, as a single string. */
export function getLessonChars(lesson: number): string {
  return LESSONS.slice(0, lesson).join('');
}

/** The cumulative character set a lesson teaches, as one entry per character. */
export function getLessonCharacterSet(lesson: number): string[] {
  return [...getLessonChars(lesson)];
}
