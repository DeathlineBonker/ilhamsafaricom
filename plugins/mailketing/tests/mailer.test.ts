// @ts-ignore - bun:test types are not available under npm; this test runs with bun (bun test).
import { describe, expect, it } from "bun:test";
import { sendViaMailketing, takeLastDeliveryMessageId } from "../src/mailer";
import { takeLastDeliveryMessageId as takeViaDoor } from "../src/door";
import { readFileSync } from "node:fs";

describe("Mailketing Email Sender - Unit Tests", () => {
  it("throws if API token is missing", async () => {
    expect(
      sendViaMailketing(
        { to: "user@example.com", fromEmail: "noreply@ilhamsafari.com", subject: "Test", text: "Hello" },
        { apiToken: "" }
      )
    ).rejects.toThrow("Mailketing API token is required");
  });

  it("throws if recipient is missing", async () => {
    expect(
      sendViaMailketing(
        { fromEmail: "noreply@ilhamsafari.com", subject: "Test", text: "Hello" },
        { apiToken: "test-token" }
      )
    ).rejects.toThrow("Recipient email is required");
  });

  it("throws if sender email is missing", async () => {
    expect(
      sendViaMailketing(
        { to: "user@example.com", subject: "Test", text: "Hello" },
        { apiToken: "test-token" }
      )
    ).rejects.toThrow("Sender email (from_email) is required");
  });

  it("successfully sends email and extracts message_id", async () => {
    const mockFetch = async (url: string | URL | Request, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.mailketing.co.id/api/v2/send");
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers["Authorization"]).toBe("Bearer valid-token");
      const body = JSON.parse(init?.body as string);
      expect(body.recipient).toBe("user@example.com");
      expect(body.from_email).toBe("noreply@ilhamsafari.com");
      expect(body.from_name).toBe("Ilham Safari");
      expect(body.subject).toBe("Welcome");
      expect(body.content).toBe("<p>Welcome aboard!</p>");

      return new Response(
        JSON.stringify({
          success: true,
          data: { message_id: "msg_mk_987654321" },
          message: "Email queued successfully",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const result = await sendViaMailketing(
      {
        to: ["user@example.com"],
        fromEmail: "noreply@ilhamsafari.com",
        fromName: "Ilham Safari",
        subject: "Welcome",
        html: "<p>Welcome aboard!</p>",
      },
      {
        apiToken: "valid-token",
        fetchFn: mockFetch,
      }
    );

    expect(result.success).toBe(true);
    expect(result.messageId).toBe("msg_mk_987654321");
  });

  it("handles Mailketing API errors with clear error message", async () => {
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({
          success: false,
          data: null,
          message: "Domain not verified",
          errors: { from_email: "Domain ilhamsafari.com has not completed DNS verification" },
        }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    };

    expect(
      sendViaMailketing(
        {
          to: "user@example.com",
          fromEmail: "noreply@unverified.com",
          subject: "Test",
          text: "Testing error handling",
        },
        {
          apiToken: "valid-token",
          fetchFn: mockFetch,
        }
      )
    ).rejects.toThrow("Domain not verified");
  });
});

describe("Batch 1: payload jujur + seam lewat door", () => {
  const capture = () => {
    let body: any = null;
    const fetchFn = async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(init?.body as string);
      return new Response(JSON.stringify({
        success: true, data: { message_id: "mk-door-1" },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    return { fetchFn, body: () => body };
  };
  it("html menang atas text; payload tepat 5 field, tanpa replyTo", async () => {
    const cap = capture();
    await sendViaMailketing(
      { to: "user@example.com", subject: "S", html: "<p>html</p>", text: "plain" },
      { apiToken: "t", defaultFromEmail: "noreply@ilhamsafari.com", fetchFn: cap.fetchFn },
    );
    expect(cap.body().content).toBe("<p>html</p>");
    expect(Object.keys(cap.body()).sort()).toEqual(
      ["content", "from_email", "from_name", "recipient", "subject"]);
  });
  it("text-only terkirim sebagai text (magic link/contact)", async () => {
    const cap = capture();
    await sendViaMailketing(
      { to: "user@example.com", subject: "S2", text: "plain only" },
      { apiToken: "t", defaultFromEmail: "noreply@ilhamsafari.com", fetchFn: cap.fetchFn },
    );
    expect(cap.body().content).toBe("plain only");
  });
  it("messageId seam tersedia lewat door runtime-safe, consume-once", async () => {
    const cap = capture();
    await sendViaMailketing(
      { to: "door@example.com", subject: "Door", text: "x" },
      { apiToken: "t", defaultFromEmail: "noreply@ilhamsafari.com", fetchFn: cap.fetchFn },
    );
    expect(takeViaDoor("door@example.com", "Door")).toBe("mk-door-1");
    expect(takeLastDeliveryMessageId("door@example.com", "Door")).toBeUndefined();
  });
  it("replyTo tidak ada lagi di tipe mailer/door", () => {
    for (const rel of ["../src/mailer.ts", "../src/door.ts"]) {
      const src = readFileSync(new URL(rel, import.meta.url), "utf8");
      expect(src).not.toContain("replyTo?:");
    }
  });
});
