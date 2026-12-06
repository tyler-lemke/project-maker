/**
 * A deliberately small terminal screen: enough of the control sequences that
 * Ink's line-redraw output uses (carriage return, line feed, cursor up/down,
 * erase line/screen, column moves) to read back what a person would see.
 * Colors and other styling are ignored. It is an oracle for layout and text,
 * not a full emulator.
 */
export class Screen {
  private grid: string[][] = [];
  private row = 0;
  private col = 0;
  private pending = "";
  /** Last cursor visibility command seen: true shown, false hidden. */
  cursorVisible = true;
  /** Sequences seen that switch to an alternate screen (Ink does not use one). */
  alternateScreen = false;
  constructor(
    public columns: number,
    public rows: number,
  ) {
    this.clear();
  }
  private clear(): void {
    this.grid = Array.from({ length: this.rows }, () => []);
  }
  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    while (this.grid.length < rows) this.grid.push([]);
    if (this.grid.length > rows) this.grid.length = rows;
    this.row = Math.min(this.row, rows - 1);
    this.col = Math.min(this.col, columns - 1);
  }
  private put(char: string): void {
    if (this.col >= this.columns) {
      this.col = 0;
      this.lineFeed();
    }
    const line = (this.grid[this.row] ??= []);
    while (line.length < this.col) line.push(" ");
    line[this.col] = char;
    this.col++;
  }
  private lineFeed(): void {
    if (this.row === this.rows - 1) {
      this.grid.shift();
      this.grid.push([]);
    } else this.row++;
  }
  write(text: string): void {
    const input = this.pending + text;
    this.pending = "";
    for (let i = 0; i < input.length; i++) {
      const ch = input[i]!;
      if (ch === "\u001b") {
        if (i + 1 >= input.length) {
          this.pending = input.slice(i);
          return;
        }
        const next = input[i + 1];
        if (next === "[") {
          let j = i + 2;
          while (j < input.length && !/[@-~]/.test(input[j]!)) j++;
          if (j >= input.length) {
            this.pending = input.slice(i);
            return;
          }
          this.csi(input.slice(i + 2, j), input[j]!);
          i = j;
        } else if (next === "]") {
          // OSC: skip to BEL or ST.
          let j = i + 2;
          while (
            j < input.length &&
            input[j] !== "\u0007" &&
            !(input[j] === "\u001b" && input[j + 1] === "\\")
          )
            j++;
          if (j >= input.length) {
            this.pending = input.slice(i);
            return;
          }
          i = input[j] === "\u0007" ? j : j + 1;
        } else i += 1;
        continue;
      }
      if (ch === "\r") this.col = 0;
      else if (ch === "\n") this.lineFeed();
      else if (ch === "\b") this.col = Math.max(0, this.col - 1);
      else if (ch >= " ") for (const c of ch) this.put(c);
    }
  }
  private csi(params: string, final: string): void {
    const n = Number(params.replace(/[?>=]/g, "").split(";")[0] || "1");
    if (params.startsWith("?")) {
      if (final === "l" && params.includes("25")) this.cursorVisible = false;
      if (final === "h" && params.includes("25")) this.cursorVisible = true;
      if (final === "h" && /1049|47|1047/.test(params))
        this.alternateScreen = true;
      return;
    }
    switch (final) {
      case "A":
        this.row = Math.max(0, this.row - n);
        break;
      case "B":
        this.row = Math.min(this.rows - 1, this.row + n);
        break;
      case "C":
        this.col = Math.min(this.columns - 1, this.col + n);
        break;
      case "D":
        this.col = Math.max(0, this.col - n);
        break;
      case "G":
        this.col = Math.max(0, n - 1);
        break;
      case "H": {
        const [r, c] = params.split(";").map((x) => Number(x || "1"));
        this.row = Math.min(this.rows - 1, Math.max(0, (r ?? 1) - 1));
        this.col = Math.min(this.columns - 1, Math.max(0, (c ?? 1) - 1));
        break;
      }
      case "K": {
        const mode = params === "" ? 0 : Number(params);
        const line = (this.grid[this.row] ??= []);
        if (mode === 2) this.grid[this.row] = [];
        else if (mode === 1) for (let k = 0; k <= this.col; k++) line[k] = " ";
        else line.length = Math.min(line.length, this.col);
        break;
      }
      case "J": {
        const mode = params === "" ? 0 : Number(params);
        if (mode === 2 || mode === 3) this.clear();
        else if (mode === 0) {
          const line = (this.grid[this.row] ??= []);
          line.length = Math.min(line.length, this.col);
          for (let r = this.row + 1; r < this.rows; r++) this.grid[r] = [];
        }
        break;
      }
      default:
        break;
    }
  }
  /** The visible lines, trailing blanks trimmed. */
  lines(): string[] {
    return this.grid.map((l) => l.join("").trimEnd());
  }
  text(): string {
    return this.lines().join("\n").trimEnd();
  }
}
