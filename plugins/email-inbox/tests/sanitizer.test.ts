// @ts-ignore - bun:test types are supplied by Bun.
import { expect, test } from "bun:test";
import { sanitizeHtml } from "../src/rules";

test("email content cannot retain executable scripts or event handlers", () => {
  const html = sanitizeHtml('<script>alert(1)</script><img src="https://example.com/a.png" onerror="alert(2)"><a href="jav&#x61;script:alert(3)">Open</a>');
  expect(html).not.toMatch(/<script\b|\bonerror\s*=|javascript:/i);
});

test("email content cannot create forms or embedded browsing contexts", () => {
  expect(sanitizeHtml('<form action="https://example.com"><input name="token"></form><iframe src="https://example.com"></iframe><object data="https://example.com"></object>')).not.toMatch(/<(form|input|iframe|object)\b/i);
});