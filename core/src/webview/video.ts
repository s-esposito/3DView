// A video file's frames by time: which one is shown is a function of the time asked for alone, so scrubbing, a loop
// and an exported video agree. Decoding takes a while, so `show` draws the frame if it is there and otherwise
// as soon as it is (`onDraw`); what must have exactly that one (a capture, a video) awaits `ready`.
import { ALL_FORMATS, BufferSource, Input, VideoSampleSink, type VideoSample } from "mediabunny";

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
  private frames: F[] = []; // in order: the first is the one for `wanted`, once decoded up to it
  /** The earliest time the frames held answer for. */
  private from = 0;
  private source?: AsyncGenerator<F, void, unknown>;
  private ended = false;
  private closed = false;
  private work?: Promise<void>;
  private drawn?: F;

  /** `read`: the frames in order from the one at a time on. `draw` is given each to be shown. `opening`: the first
   *  frames, and when the last of them ends: kept, so that a loop is back at its start without a wait. */
  constructor(
    private readonly read: (from: number) => AsyncGenerator<F, void, unknown>, private readonly draw: (frame: F) => void,
    private readonly opening?: { frames: readonly F[]; end: number }
  ) {}

  /** Ask for the frame at `time`: drawn at once if it is decoded, else as soon as it is. */
  show(time: number): void {
    if (this.closed) return;
    this.wanted = time;
    this.settle();
    this.decoding().catch(() => {}); // `ready` tells it
  }

  private decoding(): Promise<void> {
    return (this.work ??= this.decode().finally(() => (this.work = undefined)));
  }

  /** Resolves once the frame last asked for is the one drawn. */
  async ready(): Promise<void> {
    while (!this.closed && !this.has() && !this.opens) await this.decoding();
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

  private get opens(): boolean {
    return this.opening !== undefined && this.wanted < this.opening.end;
  }

  /** Let go of what is before the wanted frame, and draw that one. */
  private settle(): void {
    while (this.frames.length > 1 && this.frames[1].timestamp <= this.next) {
      this.frames.shift()!.close();
      this.from = this.frames[0].timestamp;
    }
    const frame = this.opens ? this.opening!.frames.filter((f) => f.timestamp <= this.wanted).pop() : this.has() ? this.frames[0] : undefined;
    if (frame && frame !== this.drawn) this.draw((this.drawn = frame));
  }

  private async decode(): Promise<void> {
    while (!this.closed && !(this.has() && (this.ended || this.frames.length > AHEAD))) {
      const last = this.frames[this.frames.length - 1];
      if (!this.source || this.next < this.from || (last && !this.ended && this.next > last.timestamp + JUMP)) {
        this.drop();
        this.source = this.read((this.from = this.next));
      }
      const source = this.source!;
      const { value, done } = await source.next();
      if (this.closed) return value?.close();
      if (done) this.ended = true;
      else this.frames.push(value);
      if (done && this.frames.length === 0) {
        if (this.opens) return; // it is no longer than the kept ones
        throw new Error("the video has no frame there");
      }
      this.settle();
    }
  }

  private drop(): void {
    for (const frame of this.frames) frame.close();
    this.frames = [];
    this.ended = false;
    void this.source?.return();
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
  readonly canvas: HTMLCanvasElement;
  /** Told when another frame was drawn into `canvas`. */
  onDraw?: () => void;
  private readonly reader: FrameReader<VideoSample>;

  private constructor(
    private readonly input: Input, sink: VideoSampleSink, size: { width: number; height: number }, opening: VideoSample[], private readonly start: number,
    /** From its first frame to its last, in seconds. */
    readonly span: number,
    /** Half of a frame's time. */
    private readonly half: number
  ) {
    this.canvas = Object.assign(document.createElement("canvas"), size);
    const context = this.canvas.getContext("2d", { alpha: false })!;
    this.reader = new FrameReader((from) => sink.samples(from), (frame) => {
      frame.draw(context, 0, 0, size.width, size.height);
      this.onDraw?.();
    }, { frames: opening, end: opening[opening.length - 1].timestamp + 2 * half });
  }

  /** Open a video (.mp4 / .webm), at its first frame. Throws, saying why, on one this browser cannot play. */
  static async open(bytes: Uint8Array<ArrayBuffer>, name: string): Promise<Video> {
    const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(bytes) });
    try {
      const track = await input.getPrimaryVideoTrack().catch(() => null);
      if (!track) throw new Error(`${name} has no video that can be read.`);
      if (typeof VideoDecoder === "undefined" || !(await track.canDecode())) {
        throw new Error(`${name}: this app cannot play its format (${track.codec ?? "unknown"}). H.264 in an .mp4 plays nearly everywhere.`);
      }
      const sink = new VideoSampleSink(track), start = await track.getFirstTimestamp(), end = await track.computeDuration();
      const opening: VideoSample[] = [];
      for await (const frame of sink.samples(start)) if (opening.push(frame) === OPENING) break;
      const last = await sink.getSample(end);
      if (opening.length === 0) throw new Error(`${name} has no picture in it.`);
      const span = Math.max(0, (last?.timestamp ?? start) - start), length = last?.duration || end - start - span;
      last?.close();
      const size = { width: await track.getDisplayWidth(), height: await track.getDisplayHeight() };
      const video = new Video(input, sink, size, opening, start, span, length / 2);
      video.show(0);
      await video.ready();
      return video;
    } catch (err) {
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
