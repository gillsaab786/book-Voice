/** Where you're listening right now, so the converter can do the next chapter first. */
export const listening: {
  bookId?: string;
  chapter: number;
  /** a chapter you're listening to while it's still being recorded: its audio is streamed to the player chunk by chunk */
  live?: { bookId: string; chapter: number };
} = { chapter: -1 };
