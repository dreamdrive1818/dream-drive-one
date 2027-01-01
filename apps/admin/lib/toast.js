export function toast(message, tone = "success") {
  if (typeof window === "undefined" || !message) return;
  window.dispatchEvent(new CustomEvent("dd-toast", { detail: { message: String(message), tone } }));
}

export const notify = {
  success: (message) => toast(message, "success"),
  error: (message) => toast(message instanceof Error ? message.message : message, "error"),
  info: (message) => toast(message, "info"),
};
