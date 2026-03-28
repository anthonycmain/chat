/**
 * Tests for WhatsApp Flows support:
 * - modalToWhatsAppFlow converter
 * - encodeFlowToken / decodeFlowToken helpers
 * - nfm_reply webhook handling → processModalSubmit
 */

import { createHmac } from "node:crypto";
import type { ModalElement } from "chat";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decodeFlowToken, encodeFlowToken, modalToWhatsAppFlow } from "./flows";
import { WhatsAppAdapter } from "./index";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function createTestAdapter(): WhatsAppAdapter {
  return new WhatsAppAdapter({
    accessToken: "test-token",
    appSecret: "test-secret",
    phoneNumberId: "123456789",
    verifyToken: "test-verify-token",
    userName: "test-bot",
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    },
  });
}

function makeSignature(body: string, secret = "test-secret"): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function makeNfmReplyWebhook(responseJson: string) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "entry-1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                phone_number_id: "123456789",
                display_phone_number: "+1",
              },
              contacts: [{ profile: { name: "Alice" }, wa_id: "15551234567" }],
              messages: [
                {
                  id: "wamid.FLOW001",
                  from: "15551234567",
                  timestamp: "1700000000",
                  type: "interactive",
                  interactive: {
                    type: "nfm_reply",
                    nfm_reply: {
                      response_json: responseJson,
                      body: "Sent",
                      name: "flow",
                    },
                  },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// encodeFlowToken / decodeFlowToken
// ---------------------------------------------------------------------------

describe("encodeFlowToken / decodeFlowToken", () => {
  it("round-trips a contextId and callbackId", () => {
    const token = encodeFlowToken("ctx-123", "feedback_form");
    const decoded = decodeFlowToken(token);
    expect(decoded).toEqual({
      contextId: "ctx-123",
      callbackId: "feedback_form",
    });
  });

  it("encodes an empty contextId", () => {
    const token = encodeFlowToken("", "my_modal");
    const decoded = decodeFlowToken(token);
    expect(decoded).toEqual({ contextId: "", callbackId: "my_modal" });
  });

  it("returns null for tokens without the chat: prefix", () => {
    expect(decodeFlowToken("some-other-token")).toBeNull();
    expect(decodeFlowToken("")).toBeNull();
  });

  it("returns null for a token with a malformed payload", () => {
    // base64url of invalid JSON
    const bad = `chat:${Buffer.from("not-json").toString("base64url")}`;
    expect(decodeFlowToken(bad)).toBeNull();
  });

  it("returns null when payload is missing required fields", () => {
    const bad = `chat:${Buffer.from(JSON.stringify({ x: 1 })).toString("base64url")}`;
    expect(decodeFlowToken(bad)).toBeNull();
  });

  it("produces tokens with the chat: prefix", () => {
    const token = encodeFlowToken("ctx", "cb");
    expect(token.startsWith("chat:")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// modalToWhatsAppFlow
// ---------------------------------------------------------------------------

describe("modalToWhatsAppFlow", () => {
  const baseModal: ModalElement = {
    type: "modal",
    title: "Feedback",
    callbackId: "feedback_form",
    children: [],
  };

  it("produces a valid flow JSON envelope", () => {
    const flow = modalToWhatsAppFlow(baseModal);
    expect(flow.version).toBe("6.1");
    expect(flow.screens).toHaveLength(1);
    expect(flow.screens[0].id).toBe("MAIN");
    expect(flow.screens[0].terminal).toBe(true);
    expect(flow.screens[0].layout.type).toBe("SingleColumnLayout");
  });

  it("uses modal title as screen title (truncated to 20 chars)", () => {
    const modal = {
      ...baseModal,
      title: "A very long title that exceeds the limit",
    };
    const flow = modalToWhatsAppFlow(modal);
    expect(flow.screens[0].title).toHaveLength(20);
  });

  it("auto-appends a Footer using submitLabel", () => {
    const modal = { ...baseModal, submitLabel: "Send Feedback" };
    const flow = modalToWhatsAppFlow(modal);
    const form = flow.screens[0].layout.children[0];
    const footer = form.children.at(-1);
    expect(footer.type).toBe("Footer");
    if (footer.type === "Footer") {
      expect(footer.label).toBe("Send Feedback");
    }
  });

  it("auto-appends a Footer with 'Submit' when submitLabel is absent", () => {
    const flow = modalToWhatsAppFlow(baseModal);
    const form = flow.screens[0].layout.children[0];
    const footer = form.children.at(-1);
    expect(footer.type).toBe("Footer");
    if (footer.type === "Footer") {
      expect(footer.label).toBe("Submit");
    }
  });

  it("converts TextInputElement to TextInput component", () => {
    const modal: ModalElement = {
      ...baseModal,
      children: [
        {
          type: "text_input",
          id: "name",
          label: "Your name",
          placeholder: "Enter name",
          initialValue: "Alice",
          maxLength: 50,
        },
      ],
    };
    const flow = modalToWhatsAppFlow(modal);
    const form = flow.screens[0].layout.children[0];
    const input = form.children[0];
    expect(input.type).toBe("TextInput");
    if (input.type === "TextInput") {
      expect(input.name).toBe("name");
      expect(input.label).toBe("Your name");
      expect(input["helper-text"]).toBe("Enter name");
      expect(input["init-value"]).toBe("Alice");
      expect(input["max-length"]).toBe(50);
      expect(input.required).toBe(true);
    }
  });

  it("marks TextInput as not required when optional=true", () => {
    const modal: ModalElement = {
      ...baseModal,
      children: [
        { type: "text_input", id: "note", label: "Note", optional: true },
      ],
    };
    const flow = modalToWhatsAppFlow(modal);
    const input = flow.screens[0].layout.children[0].children[0];
    expect(input.type).toBe("TextInput");
    if (input.type === "TextInput") {
      expect(input.required).toBeUndefined();
    }
  });

  it("converts SelectElement to Dropdown component", () => {
    const modal: ModalElement = {
      ...baseModal,
      children: [
        {
          type: "select",
          id: "priority",
          label: "Priority",
          options: [
            { label: "High", value: "high" },
            { label: "Low", value: "low", description: "Not urgent" },
          ],
          initialOption: "low",
        },
      ],
    };
    const flow = modalToWhatsAppFlow(modal);
    const dropdown = flow.screens[0].layout.children[0].children[0];
    expect(dropdown.type).toBe("Dropdown");
    if (dropdown.type === "Dropdown") {
      expect(dropdown.name).toBe("priority");
      expect(dropdown["data-source"]).toEqual([
        { id: "high", title: "High" },
        { id: "low", title: "Low" },
      ]);
      expect(dropdown["init-value"]).toBe("low");
    }
  });

  it("converts RadioSelectElement to RadioButtonsGroup component", () => {
    const modal: ModalElement = {
      ...baseModal,
      children: [
        {
          type: "radio_select",
          id: "rating",
          label: "Rating",
          options: [
            { label: "Good", value: "good", description: "Positive" },
            { label: "Bad", value: "bad" },
          ],
          initialOption: "good",
        },
      ],
    };
    const flow = modalToWhatsAppFlow(modal);
    const radio = flow.screens[0].layout.children[0].children[0];
    expect(radio.type).toBe("RadioButtonsGroup");
    if (radio.type === "RadioButtonsGroup") {
      expect(radio.name).toBe("rating");
      expect(radio["data-source"][0].description).toBe("Positive");
      expect(radio["init-value"]).toBe("good");
    }
  });

  it("converts TextElement to TextBody", () => {
    const modal: ModalElement = {
      ...baseModal,
      children: [{ type: "text", content: "Some body text" }],
    };
    const flow = modalToWhatsAppFlow(modal);
    const text = flow.screens[0].layout.children[0].children[0];
    expect(text.type).toBe("TextBody");
    if (text.type === "TextBody") {
      expect(text.text).toBe("Some body text");
    }
  });

  it("converts FieldsElement to multiple TextBody entries", () => {
    const modal: ModalElement = {
      ...baseModal,
      children: [
        {
          type: "fields",
          children: [
            { type: "field", label: "Name", value: "Alice" },
            { type: "field", label: "Role", value: "Admin" },
          ],
        },
      ],
    };
    const flow = modalToWhatsAppFlow(modal);
    const form = flow.screens[0].layout.children[0];
    // FieldsElement → 2 TextBody + 1 Footer
    expect(form.children).toHaveLength(3);
    expect(form.children[0].type).toBe("TextBody");
    expect(form.children[1].type).toBe("TextBody");
    if (form.children[0].type === "TextBody") {
      expect(form.children[0].text).toBe("Name: Alice");
    }
  });
});

// ---------------------------------------------------------------------------
// nfm_reply webhook → processModalSubmit
// ---------------------------------------------------------------------------

describe("handleWebhook - nfm_reply flow completion", () => {
  const mockChat = {
    processMessage: vi.fn(),
    processReaction: vi.fn(),
    processAction: vi.fn(),
    processModalSubmit: vi.fn().mockResolvedValue(undefined),
    processModalClose: vi.fn(),
    processSlashCommand: vi.fn(),
    processMemberJoinedChannel: vi.fn(),
    getState: vi.fn(),
    getUserName: () => "test-bot",
    getLogger: () => ({
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("routes nfm_reply to processModalSubmit with correct values", async () => {
    const adapter = createTestAdapter();
    await adapter.initialize(mockChat as never);

    const flowToken = encodeFlowToken("ctx-42", "my_form");
    const responseJson = JSON.stringify({
      flow_token: flowToken,
      name: "Alice",
      email: "alice@example.com",
    });

    const payload = makeNfmReplyWebhook(responseJson);
    const body = JSON.stringify(payload);
    const sig = makeSignature(body);

    const response = await adapter.handleWebhook(
      new Request("https://example.com/webhook", {
        method: "POST",
        headers: {
          "x-hub-signature-256": sig,
          "content-type": "application/json",
        },
        body,
      })
    );

    expect(response.status).toBe(200);
    expect(mockChat.processModalSubmit).toHaveBeenCalledOnce();

    const [event, contextId] = mockChat.processModalSubmit.mock.calls[0];
    expect(event.callbackId).toBe("my_form");
    expect(event.viewId).toBe(flowToken);
    expect(event.values).toEqual({
      name: "Alice",
      email: "alice@example.com",
    });
    expect(event.user.userId).toBe("15551234567");
    expect(event.user.userName).toBe("Alice");
    expect(contextId).toBe("ctx-42");
  });

  it("ignores nfm_reply with missing flow_token", async () => {
    const adapter = createTestAdapter();
    await adapter.initialize(mockChat as never);

    const responseJson = JSON.stringify({ name: "Bob" }); // no flow_token
    const payload = makeNfmReplyWebhook(responseJson);
    const body = JSON.stringify(payload);
    const sig = makeSignature(body);

    await adapter.handleWebhook(
      new Request("https://example.com/webhook", {
        method: "POST",
        headers: {
          "x-hub-signature-256": sig,
          "content-type": "application/json",
        },
        body,
      })
    );

    expect(mockChat.processModalSubmit).not.toHaveBeenCalled();
  });

  it("ignores nfm_reply with unrecognised flow_token prefix", async () => {
    const adapter = createTestAdapter();
    await adapter.initialize(mockChat as never);

    const responseJson = JSON.stringify({ flow_token: "external-token-xyz" });
    const payload = makeNfmReplyWebhook(responseJson);
    const body = JSON.stringify(payload);
    const sig = makeSignature(body);

    await adapter.handleWebhook(
      new Request("https://example.com/webhook", {
        method: "POST",
        headers: {
          "x-hub-signature-256": sig,
          "content-type": "application/json",
        },
        body,
      })
    );

    expect(mockChat.processModalSubmit).not.toHaveBeenCalled();
  });

  it("coerces non-string form values to JSON strings", async () => {
    const adapter = createTestAdapter();
    await adapter.initialize(mockChat as never);

    const flowToken = encodeFlowToken("", "form2");
    const responseJson = JSON.stringify({
      flow_token: flowToken,
      count: 42,
      active: true,
    });

    const payload = makeNfmReplyWebhook(responseJson);
    const body = JSON.stringify(payload);
    const sig = makeSignature(body);

    await adapter.handleWebhook(
      new Request("https://example.com/webhook", {
        method: "POST",
        headers: {
          "x-hub-signature-256": sig,
          "content-type": "application/json",
        },
        body,
      })
    );

    const [event] = mockChat.processModalSubmit.mock.calls[0];
    expect(event.values.count).toBe("42");
    expect(event.values.active).toBe("true");
  });

  it("does not call processModalSubmit for regular button_reply", async () => {
    const adapter = createTestAdapter();
    await adapter.initialize(mockChat as never);

    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "entry-1",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  phone_number_id: "123456789",
                  display_phone_number: "+1",
                },
                contacts: [{ profile: { name: "Bob" }, wa_id: "15551234567" }],
                messages: [
                  {
                    id: "wamid.BTN001",
                    from: "15551234567",
                    timestamp: "1700000000",
                    type: "interactive",
                    interactive: {
                      type: "button_reply",
                      button_reply: {
                        id: 'chat:{"a":"action1"}',
                        title: "Yes",
                      },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const body = JSON.stringify(payload);
    const sig = makeSignature(body);

    await adapter.handleWebhook(
      new Request("https://example.com/webhook", {
        method: "POST",
        headers: {
          "x-hub-signature-256": sig,
          "content-type": "application/json",
        },
        body,
      })
    );

    expect(mockChat.processModalSubmit).not.toHaveBeenCalled();
    expect(mockChat.processAction).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// triggerId on action events
// ---------------------------------------------------------------------------

describe("handleWebhook - triggerId on action events", () => {
  const mockChat = {
    processMessage: vi.fn(),
    processReaction: vi.fn(),
    processAction: vi.fn(),
    processModalSubmit: vi.fn(),
    processModalClose: vi.fn(),
    processSlashCommand: vi.fn(),
    processMemberJoinedChannel: vi.fn(),
    getState: vi.fn(),
    getUserName: () => "test-bot",
    getLogger: () => ({
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sets triggerId = threadId for button_reply action events", async () => {
    const adapter = createTestAdapter();
    await adapter.initialize(mockChat as never);

    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "e",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  phone_number_id: "123456789",
                  display_phone_number: "+1",
                },
                contacts: [{ profile: { name: "User" }, wa_id: "15551234567" }],
                messages: [
                  {
                    id: "wamid.BTN002",
                    from: "15551234567",
                    timestamp: "1700000000",
                    type: "interactive",
                    interactive: {
                      type: "button_reply",
                      button_reply: {
                        id: 'chat:{"a":"do_thing"}',
                        title: "Do it",
                      },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const body = JSON.stringify(payload);
    const sig = makeSignature(body);

    await adapter.handleWebhook(
      new Request("https://example.com/webhook", {
        method: "POST",
        headers: {
          "x-hub-signature-256": sig,
          "content-type": "application/json",
        },
        body,
      })
    );

    expect(mockChat.processAction).toHaveBeenCalledOnce();
    const [event] = mockChat.processAction.mock.calls[0];
    expect(event.triggerId).toBe("whatsapp:123456789:15551234567");
    expect(event.triggerId).toBe(event.threadId);
  });
});
