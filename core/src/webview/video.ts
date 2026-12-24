// A video file's frames by time: which one is shown is a function of the time asked for alone, so scrubbing, a loop
// and an exported video agree. Decoding takes a while, so `show` draws the frame if it is there and otherwise
// as soon as it is (`onDraw`); what must have exactly that one (a capture, a video) awaits `ready`.
import * as THREE from "three";
import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input, VideoSampleSink, type InputVideoTrack, type VideoSample } from "mediabunny";

/** A decoded frame. */
export interface Frame {
  /** When it starts, in seconds. */
  readonly timestamp: number;
  close(): void;
}

/** Frames held beyond the one shown: a few, as a decoder may have no more buffers to give. */
const AHEAD = 4;
/** Frames of its start that a video keeps: a third of a second for the decoder to start again in. */
const OPENING = 10;
/** Seconds ahead reached by decoding on, rather than by starting again from a key frame. */
const JUMP = 1;

/** The frame for a time, of a file's frames in order. Knows no file format (Video gives it one). */
export class FrameReader<F extends Frame> {
  private wanted = 0;
  private frames: F[] = []; // in order: the first is the one for `next`, once decoded up to it
  /** The earliest time the frames held answer for. */
  private from = 0;
  private source?: AsyncGenerator<F, void, unknown>;
  private ended = false;
  private closed = false;
  private work?: Promise<void>;
  private drawn?: F;

  /** `read`: the frames in order from the one at a time on. `draw` is given each to be shown. `keyAt`: when the last key
   *  frame up to a time starts. `opening`: the first frames, and when what follows them starts (Infinity: nothing
   *  does): kept, so that a loop is back at its start without a wait. */
  constructor(
    private readonly read: (from: number) => AsyncGenerator<F, void, unknown>, private readonly draw: (frame: F) => void,
    private readonly keyAt: (time: number) => Promise<number> = async (time) => time,
    private readonly opening?: { frames: readonly F[]; end: number }
  ) {}

  /** Ask for the frame at `time`: drawn at once if it is decoded, else as soon as it is. One that comes too late
   *  is drawn as well, on the way to the one asked for meanwhile: a slow decoder skips frames, but does not stop. */
  show(time: number): void {
    if (this.closed) return;
    this.wanted = time;
    this.settle();
    if (this.next < Infinity) this.decoding().catch(() => {}); // `ready` tells it
  }

  private decoding(): Promise<void> {
    return (this.work ??= this.decode().finally(() => (this.work = undefined)));
  }

  /** Resolves once the frame last asked for is the one drawn. */
  async ready(): Promise<void> {
    while (!this.closed && !this.has() && !this.opens) await this.decoding();
  }

  private get opens(): boolean {
    return this.opening !== undefined && this.wanted < this.opening.end;
  }

  /** The time to decode for: while the kept frames are shown, their end, so what follows is there in time. */
  private get next(): number {
    return this.opens ? this.opening!.end : this.wanted;
  }

  /** Whether the frame for that time is known to be the first held. */
  private has(): boolean {
    const [first, second] = this.frames;
    return first !== undefined && this.from <= this.next && (second ? second.timestamp > this.next : this.ended);
  }

  /** Let go of what is before the frame for now, and draw that one, or the nearest there is. */
  private settle(): void {
    while (this.frames.length > 1 && this.frames[1].timestamp <= this.next) {
      this.frames.shift()!.close();
      this.from = this.frames[0].timestamp;
    }
    const frame = this.opens ? this.opening!.frames.filter((f) => f.timestamp <= this.wanted).pop() : this.frames[0];
    if (frame && frame !== this.drawn) this.draw((this.drawn = frame));
  }

  private async decode(): Promise<void> {
    while (!this.closed && !(this.has() && (this.ended || this.frames.length > AHEAD))) {
      try {
        if (await this.misplaced()) {
          this.drop();
          this.source = this.read((this.from = this.next));
        }
        if (this.closed) return;
        const { value, done } = await this.source!.next();
        if (this.closed) return value?.close();
        if (done) this.ended = true;
        else {
          if (this.frames.length === 0) this.from = Math.min(this.from, value.timestamp);
          this.frames.push(value);
        }
        if (this.frames.length === 0) throw new Error("the video has no frame there");
      } catch (err) {
        if (this.closed) return; // its file went with it
        this.drop(); // one that failed only ever says it is at its end
        throw err;
      }
      this.settle();
    }
  }

  /** Whether to start reading at another place: at none yet, past the time, or so far before it that a key frame
   *  is nearer. Without one between, starting again would go through the same frames. */
  private async misplaced(): Promise<boolean> {
    if (!this.source || this.next < this.from) return true;
    const last = this.frames[this.frames.length - 1];
    return last !== undefined && !this.ended && this.next > last.timestamp + JUMP && (await this.keyAt(this.next)) > last.timestamp;
  }

  private drop(): void {
    for (const frame of this.frames) frame.close();
    this.frames = [];
    this.ended = false;
    this.source?.return().catch(() => {});
    this.source = undefined;
  }

  close(): void {
    this.closed = true;
    this.drop();
    this.opening?.frames.forEach((frame) => frame.close());
  }
}

export class Video {
  /** The frame shown. */
  readonly texture: THREE.CanvasTexture;
  /** Told when that is another one. */
  onDraw?: () => void;
  private readonly reader: FrameReader<VideoSample>;

  private constructor(
    private readonly input: Input, track: InputVideoTrack, readonly width: number, readonly height: number,
    opening: { frames: VideoSample[]; end: number }, private readonly start: number,
    /** From its first frame to its last, in seconds. */
    readonly span: number,
    /** Half of a usual frame's time. */
    private readonly half: number
  ) {
    const canvas = Object.assign(document.createElement("canvas"), { width, height }), context = canvas.getContext("2d", { alpha: false })!;
    this.texture = new THREE.CanvasTexture(canvas);
    const sink = new VideoSampleSink(track), packets = new EncodedPacketSink(track);
    this.reader = new FrameReader((from) => sink.samples(from), (frame) => {
      frame.draw(context, 0, 0, width, height);
      this.texture.needsUpdate = true;
      this.onDraw?.();
    }, async (time) => (await packets.getKeyPacket(time))?.timestamp ?? start, opening);
  }

  /** Open a video (.mp4 / .webm), at its first frame. Throws, saying why, on one this browser cannot play. */
  static async open(bytes: Uint8Array<ArrayBuffer>, name: string): Promise<Video> {
    const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(bytes) }), frames: VideoSample[] = [];
    try {
      const track = await input.getPrimaryVideoTrack().catch(() => null);
      if (!track) throw new Error(`${name} has no video that can be read.`);
      if (typeof VideoDecoder === "undefined" || !(await track.canDecode())) {
        throw new Error(`${name}: this app cannot play its format (${track.codec ?? "unknown"}). H.264 in an .mp4 plays nearly everywhere.`);
      }
      const sink = new VideoSampleSink(track), start = await track.getFirstTimestamp();
      for await (const frame of sink.samples(start)) if (frames.push(frame) > OPENING) break;
      const last = await sink.getSample(await track.computeDuration());
      if (!last || frames.length === 0) throw new Error(`${name} has no picture in it.`);
      const span = last.timestamp - start;
      last.close();
      const steps = frames.slice(1).map((f, i) => f.timestamp - frames[i].timestamp).sort((a, b) => a - b);
      const after = frames.length > OPENING ? frames.pop()! : undefined; // the first not kept
      after?.close();
      const opening = { frames, end: after?.timestamp ?? Infinity };
      const video = new Video(input, track, await track.getDisplayWidth(), await track.getDisplayHeight(), opening, start, span,
        (steps[steps.length >> 1] ?? 0) / 2); // not each frame's own: a screen recording's may last seconds
      video.show(0);
      return video;
    } catch (err) {
      frames.forEach((frame) => frame.close());
      input.dispose();
      throw err;
    }
  }

  /** Show the frame nearest to `seconds` from its first one, held within it: an animation with a pose per frame
   *  rounds to the same one. */
  show(seconds: number): void {
    this.reader.show(this.start + Math.min(Math.max(seconds, 0), this.span) + this.half);
  }

  ready(): Promise<void> {
    return this.reader.ready();
  }

  dispose(): void {
    this.reader.close();
    this.input.dispose();
  }
}
