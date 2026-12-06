import type { ServerMsg } from "./protocol.ts";

type StreamMsg = Extract<ServerMsg, { t: "stream" }>;
type WholeStream = Extract<StreamMsg, { text: string }>;

// What the window in use was last sent of the viewed session's stream, so that a page with stream_add gets only the text
// added since. The first message after reset(), one of another session, a change between thinking and text, a text that
// does not go on from the last and the end of a stream (an empty text) go whole.
export class StreamAdds {
  private sent?: { sessionId: string; text: string; thinking: boolean };

  reset(): void {
    this.sent = undefined;
  }

  // The message to send for the stream as it stands now; none when the page has all of it already.
  next(msg: WholeStream): StreamMsg | undefined {
    const was = this.sent;
    this.sent = { sessionId: msg.sessionId, text: msg.text, thinking: msg.thinking };
    if (!was || was.sessionId !== msg.sessionId || was.thinking !== msg.thinking || !was.text || !msg.text || !msg.text.startsWith(was.text)) return msg;
    if (msg.text.length === was.text.length) return undefined;
    return { t: "stream", sessionId: msg.sessionId, at: was.text.length, add: msg.text.slice(was.text.length), thinking: msg.thinking };
  }
}
