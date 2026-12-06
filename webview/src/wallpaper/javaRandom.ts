// java.util.Random, bit for bit (the same numbers as the app's `java.util.Random(seed)` on Android and on the JVM).
// The 48-bit seed is kept in one JS number (exact below 2^53); the multiply is split into 24-bit halves so no bit is
// lost. Checked against real Java by dev/test-java-random.ts.

const TWO_24 = 0x1000000; // 2^24
const MULT_HI = 0x5de; // 0x5DEECE66D >>> 24
const MULT_LO = 0xece66d; // 0x5DEECE66D & 0xFFFFFF
const ADDEND = 0xb;

export class JavaRandom {
    private seed: number; // 0 <= seed < 2^48

    /** `new java.util.Random(seed)`: a number (a whole number, at most 2^53) or a bigint (any 64-bit long). */
    constructor(seed: number | bigint) {
        // initialScramble: (seed ^ 0x5DEECE66D) & ((1L << 48) - 1); only the low 48 bits of the seed survive the mask
        const low48 = BigInt.asUintN(48, typeof seed === 'bigint' ? seed : BigInt(seed));
        this.seed = Number(low48 ^ 0x5deece66dn);
    }

    /** `next(bits)`: seed = (seed * 0x5DEECE66D + 0xB) mod 2^48, then (int)(seed >>> (48 - bits)). */
    protected next(bits: number): number {
        const hi = Math.floor(this.seed / TWO_24);
        const lo = this.seed - hi * TWO_24;
        // (hi * 2^24 + lo) * (MULT_HI * 2^24 + MULT_LO) + ADDEND, mod 2^48 (the hi * MULT_HI * 2^48 part drops out)
        const low = lo * MULT_LO + ADDEND; // < 2^48: exact
        const carry = Math.floor(low / TWO_24);
        const newLo = low - carry * TWO_24;
        const mid = hi * MULT_LO + lo * MULT_HI + carry; // < 2^50: exact
        const newHi = mid % TWO_24;
        this.seed = newHi * TWO_24 + newLo;
        const r = Math.floor(this.seed / 2 ** (48 - bits)); // < 2^bits: exact
        return bits === 32 ? r | 0 : r; // (int) cast: 32 bits come back signed
    }

    /** `nextInt()`: any int, signed. */
    nextInt(): number;
    /** `nextInt(bound)`: 0 until [bound] (Java's legacy algorithm: power-of-two shortcut, rejection loop otherwise). */
    nextInt(bound: number): number;
    nextInt(bound?: number): number {
        if (bound === undefined) return this.next(32);
        if (!Number.isInteger(bound) || bound <= 0 || bound > 0x7fffffff) throw new RangeError('bound must be positive');
        let r = this.next(31);
        const m = bound - 1;
        if ((bound & m) === 0) {
            // (int)((bound * (long)r) >> 31): bound is a power of two, so this is r / 2^(31 - log2 bound), exact
            return Math.floor(r / (0x80000000 / bound));
        }
        // for (int u = r; u - (r = u % bound) + m < 0; u = next(31)); the sum overflows int when u is near the top
        for (let u = r; ((u - (r = u % bound) + m) | 0) < 0; u = this.next(31));
        return r;
    }

    /** `nextLong()`: ((long) next(32) << 32) + next(32), as a bigint. */
    nextLong(): bigint {
        const a = BigInt(this.next(32));
        const b = BigInt(this.next(32));
        return BigInt.asIntN(64, (a << 32n) + b);
    }

    /** `nextBoolean()`. */
    nextBoolean(): boolean {
        return this.next(1) !== 0;
    }

    /** `nextFloat()`: next(24) / 2^24 (always a float32 value). */
    nextFloat(): number {
        return this.next(24) / TWO_24;
    }

    /** `nextDouble()`: (((long) next(26) << 27) + next(27)) * 2^-53. */
    nextDouble(): number {
        const a = this.next(26);
        const b = this.next(27);
        return (a * 0x8000000 + b) / 2 ** 53;
    }
}
