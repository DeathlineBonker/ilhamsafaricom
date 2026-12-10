// @ts-ignore - bun:test types are not available under npm; this test runs with bun (bun test).
import { describe, expect, it } from "bun:test";
import { sendViaMailketing } from "../src/mailer";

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
