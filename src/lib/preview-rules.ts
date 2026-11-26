import { urlKind } from "./url";

/**
 * Session rule that strips framing-blocking response headers, only for sub_frames initiated by this
 * extension (the New Tab preview iframe) and only for the previewed host (requestDomains also covers subdomains).
 */
export function buildPreviewRule(extensionId: string, host: string, ruleId: number): chrome.declarativeNetRequest.Rule {
  return {
    id: ruleId,
    action: {
      type: "modifyHeaders" as chrome.declarativeNetRequest.RuleActionType,
      responseHeaders: [
        { header: "x-frame-options", operation: "remove" as chrome.declarativeNetRequest.HeaderOperation },
        { header: "content-security-policy", operation: "remove" as chrome.declarativeNetRequest.HeaderOperation },
      ],
    },
    condition: {
      resourceTypes: ["sub_frame" as chrome.declarativeNetRequest.ResourceType],
      initiatorDomains: [extensionId],
      requestDomains: [host.replace(/^www\./, "")],
    },
  };
}

/** Only public web pages get a live iframe; LAN, internal and odd URLs show the card. */
export function previewMode(url: string): "iframe" | "card" {
  return urlKind(url) === "web" ? "iframe" : "card";
}
