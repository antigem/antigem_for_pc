// JavaRandom (webview/src/wallpaper/javaRandom.ts) against real java.util.Random: the same numbers, bit for bit.
//   npx esbuild dev/test-java-random.ts --bundle --platform=node --outfile=/tmp/jr-check/test.js && node /tmp/jr-check/test.js [-v]
//
// Writes /tmp/jr-check/Check.java, runs it with `java` (source-file mode, Java 11+), prints the same lines from the TS
// port and compares them. Floats and doubles are compared as raw bits. Exit code 1 on any mismatch.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { JavaRandom } from '../webview/src/wallpaper/javaRandom';

const DIR = '/tmp/jr-check';
const N = 24; // values per sequence
const HASH_N = 200000; // values in each hashed run (hits the rejection loop of nextInt(bound) many times)

// the art's seeds and a few edge cases
const SEEDS = [
    '0', '5', '11', '21', '22', '23', '41', '42', '43', '51', '52', '61', '71', '72', '81', '82', '91', '101', '102', '103',
    '104', '105', '111', '112', '121', '122', '123', '124', '201', '301', '401', '501', '601', '-1', '123456789012',
    '25214903917', '-9223372036854775808', '9223372036854775807', '281474976710655', '281474976710656',
];
// bounds: small, powers of two (the shortcut), and big odd ones (u - r + m overflows: the rejection loop)
const BOUNDS = [1, 2, 3, 4, 7, 11, 16, 1000, 1 << 30, 1073741825, 1500000000, 2147483647];

const JAVA = `
import java.util.Random;

public class Check {
    static final String[] SEEDS = { ${SEEDS.map((s) => `"${s}"`).join(', ')} };
    static final int[] BOUNDS = { ${BOUNDS.join(', ')} };
    static final int N = ${N};
    static final int HASH_N = ${HASH_N};

    public static void main(String[] args) {
        StringBuilder out = new StringBuilder();
        for (String s : SEEDS) {
            long seed = Long.parseLong(s);
            Random r;
            r = new Random(seed); out.append(s).append(" nextInt"); for (int i = 0; i < N; i++) out.append(' ').append(r.nextInt()); out.append('\\n');
            for (int b : BOUNDS) {
                r = new Random(seed); out.append(s).append(" nextInt(").append(b).append(")");
                for (int i = 0; i < N; i++) out.append(' ').append(r.nextInt(b));
                out.append('\\n');
            }
            r = new Random(seed); out.append(s).append(" nextFloat"); for (int i = 0; i < N; i++) out.append(' ').append(Float.floatToRawIntBits(r.nextFloat())); out.append('\\n');
            r = new Random(seed); out.append(s).append(" nextDouble"); for (int i = 0; i < N; i++) out.append(' ').append(Double.doubleToRawLongBits(r.nextDouble())); out.append('\\n');
            r = new Random(seed); out.append(s).append(" nextBoolean"); for (int i = 0; i < N; i++) out.append(' ').append(r.nextBoolean()); out.append('\\n');
            r = new Random(seed); out.append(s).append(" nextLong"); for (int i = 0; i < N; i++) out.append(' ').append(r.nextLong()); out.append('\\n');
            // the art's mix: floats, small bounds, booleans, one after another on one generator
            r = new Random(seed); out.append(s).append(" mixed");
            for (int i = 0; i < N; i++) {
                out.append(' ').append(Float.floatToRawIntBits(r.nextFloat()));
                out.append(' ').append(r.nextInt(3));
                out.append(' ').append(r.nextBoolean());
                out.append(' ').append(r.nextInt(4));
                out.append(' ').append(r.nextInt(11));
                out.append(' ').append(Double.doubleToRawLongBits(r.nextDouble()));
                out.append(' ').append(r.nextLong());
                out.append(' ').append(r.nextInt());
            }
            out.append('\\n');
        }
        // long runs, hashed: h = h * 31 + value (long, wrapping)
        for (int b : BOUNDS) {
            Random r = new Random(b * 7919L);
            long h = 0;
            for (int i = 0; i < HASH_N; i++) h = h * 31 + r.nextInt(b);
            out.append("hash nextInt(").append(b).append(") ").append(h).append('\\n');
        }
        Random r = new Random(424242L);
        long h = 0;
        for (int i = 0; i < HASH_N; i++) h = h * 31 + Float.floatToRawIntBits(r.nextFloat());
        out.append("hash nextFloat ").append(h).append('\\n');
        System.out.print(out);
    }
}
`;

const f32 = new DataView(new ArrayBuffer(8));
const floatBits = (v: number): number => (f32.setFloat32(0, v), f32.getInt32(0));
const doubleBits = (v: number): bigint => (f32.setFloat64(0, v), f32.getBigInt64(0));

function tsLines(): string[] {
    const out: string[] = [];
    for (const s of SEEDS) {
        const seed = BigInt(s);
        const seq = (name: string, one: (r: JavaRandom) => string): void => {
            const r = new JavaRandom(seed);
            const vals: string[] = [];
            for (let i = 0; i < N; i++) vals.push(one(r));
            out.push(`${s} ${name} ${vals.join(' ')}`);
        };
        seq('nextInt', (r) => String(r.nextInt()));
        for (const b of BOUNDS) seq(`nextInt(${b})`, (r) => String(r.nextInt(b)));
        seq('nextFloat', (r) => String(floatBits(r.nextFloat())));
        seq('nextDouble', (r) => String(doubleBits(r.nextDouble())));
        seq('nextBoolean', (r) => String(r.nextBoolean()));
        seq('nextLong', (r) => String(r.nextLong()));
        seq('mixed', (r) =>
            [floatBits(r.nextFloat()), r.nextInt(3), r.nextBoolean(), r.nextInt(4), r.nextInt(11), doubleBits(r.nextDouble()), r.nextLong(), r.nextInt()].join(' '),
        );
    }
    const hash = (h: bigint, v: number): bigint => BigInt.asIntN(64, h * 31n + BigInt(v));
    for (const b of BOUNDS) {
        const r = new JavaRandom(b * 7919);
        let h = 0n;
        for (let i = 0; i < HASH_N; i++) h = hash(h, r.nextInt(b));
        out.push(`hash nextInt(${b}) ${h}`);
    }
    const r = new JavaRandom(424242);
    let h = 0n;
    for (let i = 0; i < HASH_N; i++) h = hash(h, floatBits(r.nextFloat()));
    out.push(`hash nextFloat ${h}`);
    return out;
}

function main(): void {
    const verbose = process.argv.includes('-v');
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, 'Check.java');
    fs.writeFileSync(file, JAVA);
    const javaOut = execFileSync('java', [file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trimEnd().split('\n');
    const ts = tsLines();
    let lines = 0;
    let values = 0;
    let badLines = 0;
    let badValues = 0;
    const n = Math.max(javaOut.length, ts.length);
    for (let i = 0; i < n; i++) {
        const j = (javaOut[i] ?? '').split(' ');
        const t = (ts[i] ?? '').split(' ');
        lines++;
        let bad = 0;
        const m = Math.max(j.length, t.length);
        for (let k = 0; k < m; k++) {
            values++;
            if (j[k] !== t[k]) bad++;
        }
        if (bad > 0) {
            badLines++;
            badValues += bad;
            if (badLines <= 10) console.log(`MISMATCH line ${i + 1}\n  java: ${javaOut[i]}\n  ts:   ${ts[i]}`);
        } else if (verbose) {
            console.log(`ok  ${ts[i].slice(0, 110)}`);
        }
    }
    console.log(`JavaRandom vs java.util.Random (TS port vs java): ${lines} lines, ${values} values compared (plus ${(BOUNDS.length + 1) * HASH_N} hashed)`);
    console.log(`  matching lines: ${lines - badLines}, mismatching lines: ${badLines}, mismatching values: ${badValues}`);
    if (javaOut.length !== ts.length) console.log(`  line counts differ: java ${javaOut.length}, ts ${ts.length}`);
    process.exit(badLines === 0 && javaOut.length === ts.length ? 0 : 1);
}

main();
