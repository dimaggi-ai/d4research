import { expect, it } from "vite-plus/test";
import { composerOverlayHeight, feedBottomInset } from "./composerInset";

it("keeps the measured composer until the animated row is ready", () => {
  expect(composerOverlayHeight(96, 44, 0)).toBe(96);
  expect(composerOverlayHeight(96, 44, 80)).toBe(132);
  expect(composerOverlayHeight(132, 80, 44)).toBe(96);
  expect(composerOverlayHeight(96, 0, 44)).toBe(96);
});

it("reserves the lifted composer, status and recording strip without adding the keyboard twice", () => {
  expect(feedBottomInset(96, 0, 0)).toBe(108);
  expect(feedBottomInset(96, 16, 44)).toBe(156);
  expect(feedBottomInset(96 + 36 + 8, 16, 44)).toBe(200);
});
