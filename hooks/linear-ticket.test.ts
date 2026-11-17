import { expect, test } from "bun:test";
import { tickets } from "./linear-ticket";

test("tickets", () => {
  expect(tickets("pick up BDG-123 and bdg-123")).toEqual(["BDG-123"]);
  expect(tickets("see https://linear.app/lottie/issue/ENG-9/some-title")).toEqual(["ENG-9"]);
  expect(tickets("UTF-8 encoding, PR-42")).toEqual([]);
});
