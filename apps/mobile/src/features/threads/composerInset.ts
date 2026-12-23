export function composerOverlayHeight(height: number, row: number, animated: number) {
  "worklet";
  // The first layout can precede the editor's first animation sample.
  return height + (row > 0 && animated > 0 ? animated - row : 0);
}

export function feedBottomInset(height: number, bottom: number, status: number) {
  "worklet";
  return height + bottom + Math.max(12, status);
}
