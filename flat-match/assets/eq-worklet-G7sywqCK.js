// Plain JavaScript without imports: the browser loads this file as it is.

// Coefficients are [b0, b1, b2, a1, a2], normalized by a0, and computed by the sender. Gliding
// them in a straight line between two stable filters stays stable.
const COEFFICIENTS = 5;

class EqCascadeProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    /** The last two input samples of each channel, x1 then x2. */
    this.input = [
      [0, 0],
      [0, 0],
    ];
    this.sections = [];
    this.stopped = false;
    for (const { id, coefficients } of options.processorOptions.sections) {
      this.add(id, coefficients);
    }
    this.port.onmessage = ({ data }) => this.receive(data);
  }

  /** Appends a section whose history is that of the signal it takes over, so it starts silently. */
  add(id, coefficients) {
    const history = this.sections.at(-1)?.state.map((state) => [state[2], state[3]]) ?? this.input;
    this.sections.push({
      id,
      current: Float64Array.from(coefficients),
      target: Float64Array.from(coefficients),
      step: new Float64Array(COEFFICIENTS),
      remaining: 0,
      remove: false,
      /** x1, x2, y1, y2 of each channel. */
      state: history.map(([first, second]) => [first, second, first, second]),
    });
  }

  receive(message) {
    if (message.type === 'stop') {
      this.stopped = true;
      return;
    }
    const length = Math.max(1, message.rampSamples);
    for (const { id, start, target, remove } of message.sections) {
      let section = this.sections.find((item) => item.id === id);
      if (!section) {
        this.add(id, start);
        section = this.sections.at(-1);
      }
      section.target.set(target);
      for (let k = 0; k < COEFFICIENTS; k += 1) {
        section.step[k] = (section.target[k] - section.current[k]) / length;
      }
      section.remaining = length;
      section.remove = Boolean(remove);
    }
  }

  process(inputs, outputs) {
    if (this.stopped) return false;
    const input = inputs[0];
    const output = outputs[0];
    const frames = output[0].length;
    for (let n = 0; n < frames; n += 1) {
      for (const section of this.sections) {
        if (section.remaining === 0) continue;
        section.remaining -= 1;
        if (section.remaining === 0) section.current.set(section.target);
        else for (let k = 0; k < COEFFICIENTS; k += 1) section.current[k] += section.step[k];
      }
      for (let channel = 0; channel < output.length; channel += 1) {
        let value = input[channel]?.[n] ?? 0;
        const history = this.input[channel];
        history[1] = history[0];
        history[0] = value;
        // Direct form I, whose state is plain signal history, so it survives new coefficients.
        for (const section of this.sections) {
          const [b0, b1, b2, a1, a2] = section.current;
          const state = section.state[channel];
          let next = b0 * value + b1 * state[0] + b2 * state[1] - a1 * state[2] - a2 * state[3];
          // Keeps a decaying tail out of the slow denormal range.
          if (Math.abs(next) < 1e-30) next = 0;
          state[1] = state[0];
          state[0] = value;
          state[3] = state[2];
          state[2] = next;
          value = next;
        }
        output[channel][n] = value;
      }
    }
    if (this.sections.some((section) => section.remove && section.remaining === 0)) {
      this.sections = this.sections.filter(
        (section) => !(section.remove && section.remaining === 0),
      );
    }
    return true;
  }
}

registerProcessor('eq-cascade', EqCascadeProcessor);
