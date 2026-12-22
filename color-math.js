/**
 * 色彩轉換、CIEDE2000 感知色差評分與調色盤產生器
 */
const ColorMath = (() => {
  /**
   * HSB (H: 0-360, S: 0-100, B: 0-100) 轉 RGB (0-255)
   */
  function hsbToRgb(h, s, b) {
    const hue = ((h % 360) + 360) % 360;
    const sat = Math.max(0, Math.min(100, s)) / 100;
    const val = Math.max(0, Math.min(100, b)) / 100;

    const c = val * sat;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = val - c;

    let r1 = 0, g1 = 0, b1 = 0;
    if (hue < 60) {
      r1 = c; g1 = x; b1 = 0;
    } else if (hue < 120) {
      r1 = x; g1 = c; b1 = 0;
    } else if (hue < 180) {
      r1 = 0; g1 = c; b1 = x;
    } else if (hue < 240) {
      r1 = 0; g1 = x; b1 = c;
    } else if (hue < 300) {
      r1 = x; g1 = 0; b1 = c;
    } else {
      r1 = c; g1 = 0; b1 = x;
    }

    return {
      r: Math.round((r1 + m) * 255),
      g: Math.round((g1 + m) * 255),
      b: Math.round((b1 + m) * 255),
    };
  }

  function hsbToCss(color) {
    const { r, g, b } = hsbToRgb(color.h, color.s, color.b);
    return `rgb(${r}, ${g}, ${b})`;
  }

  function formatHsb(color) {
    return `H${Math.round(color.h)} S${Math.round(color.s)} B${Math.round(color.b)}`;
  }

  /**
   * 根據背景色相對亮度決定前景文字該用淺色或深色
   */
  function getInkClass(color) {
    const { r, g, b } = hsbToRgb(color.h, color.s, color.b);
    const toLin = (v) => {
      const n = v / 255;
      return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
    };
    const lum = 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
    return lum > 0.36 ? 'ink-dark' : 'ink-light';
  }

  /**
   * RGB (0-255) 轉 CIELAB (D65)
   */
  function rgbToLab(r, g, b) {
    const toLin = (v) => {
      const n = v / 255;
      return n > 0.04045 ? Math.pow((n + 0.055) / 1.055, 2.4) : n / 12.92;
    };
    const rl = toLin(r);
    const gl = toLin(g);
    const bl = toLin(b);

    // sRGB -> XYZ (D65)
    const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
    const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750) / 1.00000;
    const z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883;

    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const fx = f(x);
    const fy = f(y);
    const fz = f(z);

    return {
      L: 116 * fy - 16,
      a: 500 * (fx - fy),
      b: 200 * (fy - fz),
    };
  }

  /**
   * CIEDE2000 感知色差計算
   */
  function deltaE2000(lab1, lab2) {
    const deg2rad = (d) => (d * Math.PI) / 180;
    const rad2deg = (r) => (r * 180) / Math.PI;

    const L1 = lab1.L, a1 = lab1.a, b1 = lab1.b;
    const L2 = lab2.L, a2 = lab2.a, b2 = lab2.b;

    const C1 = Math.sqrt(a1 * a1 + b1 * b1);
    const C2 = Math.sqrt(a2 * a2 + b2 * b2);
    const Cbar = (C1 + C2) / 2;
    const Cbar7 = Math.pow(Cbar, 7);
    const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + Math.pow(25, 7))));

    const a1p = (1 + G) * a1;
    const a2p = (1 + G) * a2;
    const C1p = Math.sqrt(a1p * a1p + b1 * b1);
    const C2p = Math.sqrt(a2p * a2p + b2 * b2);

    const hPrime = (ap, bp) => {
      if (ap === 0 && bp === 0) return 0;
      const angle = rad2deg(Math.atan2(bp, ap));
      return angle >= 0 ? angle : angle + 360;
    };
    const h1p = hPrime(a1p, b1);
    const h2p = hPrime(a2p, b2);

    const dLp = L2 - L1;
    const dCp = C2p - C1p;

    let dhp = 0;
    if (C1p * C2p !== 0) {
      if (Math.abs(h2p - h1p) <= 180) dhp = h2p - h1p;
      else if (h2p - h1p > 180) dhp = h2p - h1p - 360;
      else dhp = h2p - h1p + 360;
    }
    const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(deg2rad(dhp / 2));

    const Lbarp = (L1 + L2) / 2;
    const Cbarp = (C1p + C2p) / 2;

    let hbarp = h1p + h2p;
    if (C1p * C2p !== 0) {
      if (Math.abs(h1p - h2p) <= 180) hbarp = (h1p + h2p) / 2;
      else if (h1p + h2p < 360) hbarp = (h1p + h2p + 360) / 2;
      else hbarp = (h1p + h2p - 360) / 2;
    }

    const T =
      1 -
      0.17 * Math.cos(deg2rad(hbarp - 30)) +
      0.24 * Math.cos(deg2rad(2 * hbarp)) +
      0.32 * Math.cos(deg2rad(3 * hbarp + 6)) -
      0.20 * Math.cos(deg2rad(4 * hbarp - 63));

    const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
    const Cbarp7 = Math.pow(Cbarp, 7);
    const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + Math.pow(25, 7)));
    const Lbarp50 = Lbarp - 50;
    const SL = 1 + (0.015 * Lbarp50 * Lbarp50) / Math.sqrt(20 + Lbarp50 * Lbarp50);
    const SC = 1 + 0.045 * Cbarp;
    const SH = 1 + 0.015 * Cbarp * T;
    const RT = -Math.sin(deg2rad(2 * dTheta)) * RC;

    const termL = dLp / SL;
    const termC = dCp / SC;
    const termH = dHp / SH;

    return Math.sqrt(termL * termL + termC * termC + termH * termH + RT * termC * termH);
  }

  /**
   * 計算兩個 HSB 顏色的還原分數（0.00 ~ 10.00）
   */
  function scoreColors(target, guess) {
    const rgb1 = hsbToRgb(target.h, target.s, target.b);
    const rgb2 = hsbToRgb(guess.h, guess.s, guess.b);
    const lab1 = rgbToLab(rgb1.r, rgb1.g, rgb1.b);
    const lab2 = rgbToLab(rgb2.r, rgb2.g, rgb2.b);
    const dE = deltaE2000(lab1, lab2);
    const raw = 10 * Math.exp(-Math.pow(dE / 34, 1.35));
    return Math.max(0, Math.min(10, Math.round(raw * 100) / 100));
  }

  /**
   * 產生 5 個色相分散且耐看的目標顏色
   */
  function generateRoundColors(count = 5) {
    const baseHue = Math.random() * 360;
    const sectors = Array.from({ length: count }, (_, i) => i);
    // 洗牌順序，讓關卡色相不按彩虹順序排列
    for (let i = sectors.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [sectors[i], sectors[j]] = [sectors[j], sectors[i]];
    }

    return sectors.map((sector) => {
      const sectorSize = 360 / count;
      const h = Math.round((baseHue + sector * sectorSize + Math.random() * (sectorSize * 0.65)) % 360);
      const s = Math.round(24 + Math.random() * 70); // 24% - 94%
      const b = Math.round(24 + Math.random() * 72); // 24% - 96%
      return { h, s, b };
    });
  }

  /**
   * 產生與目標色拉開距離的隨機起始顏色（避免未操作就高分）
   */
  function generateStartColor(target) {
    const hueOffset = 90 + Math.random() * 180;
    const h = Math.round((target.h + hueOffset) % 360);
    const s = Math.round(35 + Math.random() * 35);
    const b = Math.round(40 + Math.random() * 30);
    return { h, s, b };
  }

  function getRoundCaption(score) {
    if (score >= 9.85) return '神乎其技！你的眼睛內建吸色器嗎？';
    if (score >= 9.5) return '幾乎分不出差別，超強色感！';
    if (score >= 9.0) return '非常精準，只差一點點就完美了。';
    if (score >= 8.0) return '相當接近！大方向與明暗都抓到了。';
    if (score >= 6.5) return '有抓到感覺，飽和度或色偏差了一點。';
    if (score >= 4.5) return '記憶有點飄移囉，下一關再扳回來！';
    return '這兩個顏色好像不太熟耶 😅';
  }

  function getFinalGrade(avg) {
    if (avg >= 9.6) return '🏆 人體吸色器';
    if (avg >= 9.0) return '🎨 頂級色彩大師';
    if (avg >= 8.2) return '✨ 敏銳色感玩家';
    if (avg >= 7.0) return '👍 穩定辨色好手';
    if (avg >= 5.5) return '🌱 色感見習生';
    return '🎲 憑感覺隨緣派';
  }

  return {
    hsbToRgb,
    hsbToCss,
    formatHsb,
    getInkClass,
    scoreColors,
    generateRoundColors,
    generateStartColor,
    getRoundCaption,
    getFinalGrade,
  };
})();
