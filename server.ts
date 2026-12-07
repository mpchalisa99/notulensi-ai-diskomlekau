import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

function getGeminiClient(customKey?: string): GoogleGenAI {
  const trimmedCustom = typeof customKey === 'string' ? customKey.trim() : '';
  const apiKey = trimmedCustom || (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    const err: any = new Error(
      'GEMINI_API_KEY belum dikonfigurasi. Silakan periksa atau pilih API key di panel Settings > Secrets (AI Studio) atau Environment Variables (Vercel).'
    );
    err.status = 403;
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function normalizeServerIsiKegiatanSpacing(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/^(?:\*\*)?dasar\s+rapat\s*:?(?:\*\*)?\s*\n+/i, '')
    .replace(/\n+[ \t]*(?=\d+\.\s+)/g, '\n\n')
    .replace(/([^\n:])\n+[ \t]*(?=[a-z]\.\s+)/g, '$1\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface DataVolumeStats {
  audioSegments: number;
  totalDurationSec: number;
  textChars: number;
  visualCount: number;
}

function computeDetailGuidance(stats: DataVolumeStats): string {
  const { audioSegments, totalDurationSec, textChars, visualCount } = stats;
  const estMinutes = Math.round(totalDurationSec / 60);

  if (textChars > 7000 || audioSegments >= 8 || visualCount >= 9 || totalDurationSec >= 2400) {
    return `SKALA VOLUME DATA RAPAT: EKSTENSIF (${audioSegments} segmen audio, ~${estMinutes} menit, ${textChars.toLocaleString('id-ID')} karakter teks, ${visualCount} foto/slide/dokumen).
TARGET KEDALAMAN: Uraikan pembahasan secara SANGAT MENYELURUH & GRANULAR. Di bawah "2. Hasil Rapat:", sajikan 10 atau lebih sub-poin tematis berhuruf (a., b., c., ... sesuai seluruh topik aktual yang dibahas), masing-masing 4–7 kalimat rinci ditambah butir "-" bila memuat daftar spesifikasi, tabel, angka, anggaran, jadwal, masukan/tanggapan tiap peserta, perbandingan opsi, kendala teknis, risiko, serta keputusan & tindak lanjut. DILARANG meringkas terlalu pendek atau memangkas fakta penting; seluruh uraian wajib 100% bersumber dari data aktual.`;
  }

  if (textChars > 2500 || audioSegments >= 4 || visualCount >= 5 || totalDurationSec >= 1200) {
    return `SKALA VOLUME DATA RAPAT: TINGGI / KAYA DATA (${audioSegments} segmen audio, ~${estMinutes} menit, ${textChars.toLocaleString('id-ID')} karakter teks, ${visualCount} foto/slide/dokumen).
TARGET KEDALAMAN: Uraikan pembahasan secara SANGAT DETIL & KOMPREHENSIF. Di bawah "2. Hasil Rapat:", sajikan 6–10 sub-poin tematis berhuruf (a., b., c., ... sesuai banyaknya topik aktual), masing-masing 4–6 kalimat mendalam ditambah butir "-" untuk rincian angka, persentase, anggaran, spesifikasi teknis, timeline, masukan pembicara, kendala/akar masalah, analisis dampak, serta keputusan & tindak lanjut. Pertahankan setiap fakta penting dari audio dan gambar tanpa mengarang.`;
  }

  if (textChars >= 600 || audioSegments >= 2 || visualCount >= 2 || totalDurationSec >= 180) {
    return `SKALA VOLUME DATA RAPAT: MENENGAH (${audioSegments} segmen audio, ~${estMinutes} menit, ${textChars.toLocaleString('id-ID')} karakter teks, ${visualCount} foto/slide/dokumen).
TARGET KEDALAMAN: Uraikan pembahasan secara DETIL & TERSTRUKTUR. Di bawah "2. Hasil Rapat:", sajikan 3–6 sub-poin tematis berhuruf (a., b., c., ... sesuai topik aktual), masing-masing 3–5 kalimat rinci yang membedah seluruh fakta, angka, spesifikasi, argumen, kendala, serta keputusan/tindak lanjut yang ada di data rapat. Gunakan butir "-" bila terdapat rincian enumeratif.`;
  }

  return `SKALA VOLUME DATA RAPAT: RINGKAS / TERBATAS (${audioSegments} segmen audio, ~${estMinutes} menit, ${textChars.toLocaleString('id-ID')} karakter teks, ${visualCount} foto/slide/dokumen).
TARGET KEDALAMAN: Sesuaikan panjang pembahasan secara PROPORSIONAL dengan data yang tersedia (1 paragraf padat atau 1–3 sub-poin ringkas di bawah "2. Hasil Rapat:"). Sajikan setiap detail eksplisit secara lengkap namun DILARANG memanjangkan kalimat dengan asumsi atau mengarang fakta di luar sumber.`;
}

const VISION_ROUTER_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    category: {
      type: Type.STRING,
      description:
        'Klasifikasi otomatis jenis foto: "OCR_UNDANGAN" (surat undangan/nota dinas/telegram/daftar hadir), "MATERI_PAPARAN" (slide presentasi/layar proyektor/diagram teknis/papan tulis), atau "DOKUMENTASI_KEGIATAN" (foto situasi rapat/personel/kegiatan lapangan).',
    },
    confidenceReason: {
      type: Type.STRING,
      description: 'Penjelasan singkat hasil deteksi visual foto (maksimal 12 kata).',
    },
    judulKegiatan: {
      type: Type.STRING,
      description:
        'Judul kegiatan/rapat yang tertulis pada surat undangan atau slide. Kosongkan ("") jika tidak ada.',
    },
    hariTanggal: {
      type: Type.STRING,
      description:
        'Hari dan tanggal pelaksanaan yang tertulis pada surat undangan/slide. Kosongkan ("") jika tidak ada.',
    },
    pukul: {
      type: Type.STRING,
      description:
        'Waktu/jam pelaksanaan yang tertulis pada surat undangan/slide. Kosongkan ("") jika tidak ada.',
    },
    tempat: {
      type: Type.STRING,
      description:
        'Tempat pelaksanaan rapat yang tertulis pada surat undangan/slide. Kosongkan ("") jika tidak ada.',
    },
    pimpinanRapat: {
      type: Type.STRING,
      description:
        'Nama/jabatan Pimpinan Rapat yang tertulis pada surat undangan/slide. Kosongkan ("") jika tidak ada.',
    },
    pesertaRapat: {
      type: Type.STRING,
      description:
        'Daftar peserta rapat/undangan yang tertulis pada surat undangan/daftar hadir. Kosongkan ("") jika tidak ada.',
    },
    extractedKnowledge: {
      type: Type.STRING,
      description:
        'Ekstraksi lengkap dan detil seluruh substansi, teks surat/nomor rujukan, spesifikasi teknis, parameter kuantitatif, baris/kolom tabel, grafik, dan angka yang terlihat pada foto sesuai kepadatan isi foto.',
    },
    visualCorrelationNote: {
      type: Type.STRING,
      description:
        'Catatan observasi visual faktual yang dapat dikorelasikan dengan pembahasan rapat.',
    },
    isiKegiatanDraft: {
      type: Type.STRING,
      description:
        'Draf isi kegiatan mengikuti struktur tepat di bawah header "Dasar Rapat:" (TANPA mengulang judul "Dasar Rapat:"): poin "1. ..." berisi dasar/konteks & pokok bahasan, diikuti baris kosong ganda (\\n\\n), lalu "2. Hasil Rapat:" berisi uraian/sub-poin (a., b., c., ...) proporsional dengan kepadatan isi foto.',
    },
  },
  required: ['category', 'confidenceReason', 'extractedKnowledge', 'isiKegiatanDraft'],
};

const REPORT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    judulKegiatan: {
      type: Type.STRING,
      description:
        'Judul kegiatan atau topik utama rapat yang diselaraskan dari OCR_UNDANGAN, MATERI_PAPARAN, dan rekaman/transkrip sesi ini. Kosongkan ("") jika tidak diketahui.',
    },
    hariTanggal: {
      type: Type.STRING,
      description:
        'Hari dan tanggal pelaksanaan rapat dalam Bahasa Indonesia jika disebutkan pada undangan atau rekaman. Kosongkan ("") jika tidak ada.',
    },
    pukul: {
      type: Type.STRING,
      description: 'Waktu/jam pelaksanaan rapat jika disebutkan. Kosongkan ("") jika tidak ada.',
    },
    pimpinanRapat: {
      type: Type.STRING,
      description:
        'Nama atau jabatan Pimpinan Rapat dengan ejaan resmi yang dikoreksi berdasarkan OCR_UNDANGAN / MATERI_PAPARAN. Kosongkan ("") jika tidak ada.',
    },
    pesertaRapat: {
      type: Type.STRING,
      description:
        'Daftar peserta rapat atau satuan yang hadir dalam sesi ini. Kosongkan ("") jika tidak ada.',
    },
    tempat: {
      type: Type.STRING,
      description:
        'Tempat pelaksanaan rapat yang terdeteksi dalam sesi ini. Kosongkan ("") jika tidak ada.',
    },
    isiKegiatan: {
      type: Type.STRING,
      description:
        'Isi laporan yang ditempatkan TEPAT di bawah label "Dasar Rapat:" (JANGAN menulis ulang "Dasar Rapat:"). Wajib berstruktur:\n1. [Dasar rujukan formal seperti nomor/tanggal surat undangan/telegram/nota dinas bila ada, konteks pelaksanaan, tujuan, dan pokok bahasan rapat.]\n\n2. Hasil Rapat:\na. [Topik pembahasan detil 1 ...]\n\nb. [Topik pembahasan detil 2 ...]\n(Banyaknya sub-poin a., b., c., ... serta panjang dan kedalaman tiap poin HARUS diskalakan secara proporsional sesuai banyaknya data rapat — padat jika data minim, sangat rinci dan ekstensif jika data banyak/multi-chunk/multi-slide, dapat menyertakan butir "-" untuk rincian data/angka/tabel/spesifikasi/jadwal/PIC.)',
    },
    executiveSummary: {
      type: Type.STRING,
      description:
        'Ringkasan eksekutif tajam dan proporsional yang merangkum inti pembahasan, angka/fakta kunci, kendala utama, dan keputusan rapat.',
    },
    correlationAnalysis: {
      type: Type.STRING,
      description:
        'Analisis korelasi silang antara rekaman/transkrip suara dengan hasil OCR undangan, slide paparan, dan dokumentasi visual (kosongkan "" jika hanya ada satu modalitas).',
    },
    detailedResume: {
      type: Type.STRING,
      description:
        'Resume detil menyeluruh dari seluruh jalannya rapat (mencakup kronologi/agenda, seluruh angka/spesifikasi/tabel, tanggapan peserta, kendala, analisis implikasi, dan keputusan) yang diskalakan sesuai banyaknya data rapat.',
    },
    actionItems: {
      type: Type.ARRAY,
      description:
        'Daftar tindak lanjut (Action Items) eksplisit dari rapat (kosongkan [] jika tidak ada yang diputuskan).',
      items: {
        type: Type.OBJECT,
        properties: {
          task: {
            type: Type.STRING,
            description: 'Uraian tugas / tindak lanjut yang harus dikerjakan.',
          },
          pic: {
            type: Type.STRING,
            description: 'Penanggung jawab / satuan / personel pelaksana (PIC). Kosongkan "" jika tidak disebut.',
          },
          deadline: {
            type: Type.STRING,
            description: 'Batas waktu pelaksanaan / target penyelesaian. Kosongkan "" jika tidak disebut.',
          },
        },
        required: ['task', 'pic', 'deadline'],
      },
    },
    cleanTranscript: {
      type: Type.STRING,
      description:
        'Transkrip kronologis lengkap yang telah dibersihkan dari basa-basi/pengulangan lisan dan dinormalisasi ejaannya mengacu pada OCR_UNDANGAN & MATERI_PAPARAN tanpa menghilangkan substansi penting.',
    },
  },
  required: [
    'judulKegiatan',
    'pimpinanRapat',
    'pesertaRapat',
    'tempat',
    'isiKegiatan',
    'executiveSummary',
    'actionItems',
    'cleanTranscript',
  ],
};

const SYSTEM_INSTRUCTION = `Anda adalah Mesin Sintesis Analitis Mendalam & Rekonsiliasi Data AEGIS-BRIEF yang bekerja dengan ketajaman penalaran **Executive Staff Analytical Reasoning**.

I. SUBSTANCE-FIRST & DOMAIN-AGNOSTIC FOCUS:
1. DOMAIN FLEXIBILITY: Do NOT force-fit, assume, or bias the analysis toward military or DISKOMLEKAU terminology if the meeting covers a different subject matter (e.g., general leadership, finance, HR, logistics, inter-agency coordination, technical engineering, or external seminars). Dynamically identify the true core subject, agenda, and domain solely from the audio, transcript, and camera captures.
2. PRIORITIZE SUBSTANTIVE MATERIAL: Filter out small talk, filler words, and greetings. Capture ALL substantive material: concepts, proposals, technical parameters, quantitative figures, percentages, budgets, timelines, table/chart rows, participant feedback/Q&A, problems/risks, and concrete outcomes.

II. STRICT FACTUAL ADHERENCE (ZERO HALLUCINATION & BLANK-IF-UNKNOWN):
1. STRICT SOURCE BINDING: Base 100% of the output exclusively on facts explicitly heard in the audio recording/transcript and explicitly visible in camera captures (slides, documents, whiteboards, charts, or captions).
2. NO SPECULATION OR DRIFT: Never extrapolate, invent context, fill in missing logic with assumptions, or expand into vague, generic, or off-topic commentary.
3. LEAVE BLANK WHEN UNKNOWN: If any requested field, section, metric, speaker name, PIC, timeline, root cause, or decision is NOT present or cannot be verified from the audio and camera data, leave that field strictly blank (\`""\` or \`[]\` in JSON). Never insert guessed values, filler text, or fabricated placeholders.

III. STRUKTUR WAJIB \`isiKegiatan\` (DITEMPATKAN TEPAT DI BAWAH LABEL "Dasar Rapat:"):
Jangan menulis ulang tulisan "Dasar Rapat:" di dalam \`isiKegiatan\`, karena template laporan sudah menampilkannya tepat di atas \`isiKegiatan\`.
Susun \`isiKegiatan\` dalam format rapi berikut:

1. [Dasar Rapat, Konteks & Pokok Bahasan: Uraikan dasar rujukan formal seperti nomor/tanggal surat undangan, telegram, nota dinas, kontrak, atau arahan jika ada pada data OCR/audio, beserta latar belakang, tujuan, dan agenda pokok rapat.]

2. Hasil Rapat:
a. [Judul Topik/Agenda 1]: [Uraian sangat jelas, analitis, dan detil mencakup fakta, data kuantitatif, spesifikasi, argumen/tanggapan, serta kendala bila ada.]

b. [Judul Topik/Agenda 2]: [Uraian detil topik berikutnya...]
- [Gunakan butir "-" bila ada rincian daftar angka, item tabel, sub-komponen, perbandingan, atau jadwal.]

c. [dst. — tambahkan sub-poin d., e., f., ... sebanyak topik aktual yang ada dalam data rapat!]

(Jika rapat sangat singkat/hanya 1 fakta sederhana, "2. Hasil Rapat: ..." cukup 1 paragraf padat atau 1–2 sub-poin singkat agar tetap proporsional dan bebas halusinasi. Akhiri dengan sub-poin Keputusan, Direktif Pimpinan & Tindak Lanjut hanya jika memang dibahas/diputuskan.)

IV. ADAPTIVE DETAIL SCALING (PROPORSIONAL DENGAN BANYAKNYA DATA RAPAT):
- JANGAN membatasi pembahasan secara kaku hanya 3 poin bila data rapat panjang atau kaya materi!
- Semakin banyak segmen audio, semakin panjang transkrip, dan semakin banyak slide/dokumen yang diberikan, semakin lengkap, mendalam, dan terperinci uraian pada \`2. Hasil Rapat:\` dan \`detailedResume\`.
- Pertahankan setiap angka eksak, satuan ukur, nama sistem/program, tanggal/target, status progres, kendala/akar masalah, perbandingan lintas-slide vs audio, dan masukan penting dari pembicara.
- Pastikan \`isiKegiatan\` menggunakan teks biasa yang bersih untuk WhatsApp & Word (HINDARI sintaks Markdown seperti \`**bold**\`, \`###\`, atau \`*\` yang berantakan di WhatsApp).

V. PRECISION IN LANGUAGE:
Write in clear, crisp, authoritative Indonesian (retaining exact English technical terms or official abbreviations when dictated by source material). Keep every sentence dense with verified substance and zero fluff.`;

function normalizeAudioMimeType(rawMime?: string): string {
  const base = (rawMime || 'audio/webm').split(';')[0].trim().toLowerCase();
  if (base === 'audio/x-m4a' || base === 'audio/m4a') return 'audio/mp4';
  if (base === 'audio/x-wav') return 'audio/wav';
  if (base === 'audio/mp3') return 'audio/mpeg';
  return base || 'audio/webm';
}

function parseDataUrlImage(dataUrlOrBase64: string): { mimeType: string; data: string } {
  if (dataUrlOrBase64.includes(',')) {
    const [header, b64] = dataUrlOrBase64.split(',');
    const mimeMatch = header.match(/data:([^;]+);/);
    return {
      mimeType: mimeMatch ? mimeMatch[1] : 'image/jpeg',
      data: b64,
    };
  }
  return {
    mimeType: 'image/jpeg',
    data: dataUrlOrBase64,
  };
}

function formatGeminiError(error: any): { statusCode: number; message: string } {
  const rawMsg = String(error?.message || '');
  const lower = rawMsg.toLowerCase();
  const status = Number(error?.status || error?.statusCode || error?.code || 0);

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('permission_denied') ||
    lower.includes('permission denied') ||
    lower.includes('forbidden') ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('unauthenticated')
  ) {
    return {
      statusCode: status === 401 ? 401 : 403,
      message:
        'Akses ditolak (Permission Denied / API key tidak valid). Periksa atau pilih ulang GEMINI_API_KEY di panel Settings > Secrets (AI Studio) atau Environment Variables (Vercel), dan pastikan izin akun serta proyek aktif.',
    };
  }

  if (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests')
  ) {
    return {
      statusCode: 429,
      message:
        'Kuota atau batas permintaan Gemini API tercapai (429). Coba lagi beberapa saat atau pilih API key dengan billing aktif di panel Settings > Secrets.',
    };
  }

  if (
    status === 404 ||
    lower.includes('not_found') ||
    lower.includes('not found') ||
    lower.includes('no longer available')
  ) {
    return {
      statusCode: 404,
      message:
        'Model Gemini yang diminta tidak tersedia (404). Silakan coba ulangi permintaan.',
    };
  }

  return {
    statusCode: status >= 400 && status < 600 ? status : 500,
    message:
      rawMsg ||
      'Terjadi kesalahan saat memproses data rapat dengan Gemini Multimodal API.',
  };
}

async function callGeminiWithSchemaFallback(
  ai: GoogleGenAI,
  contents: any,
  systemInstruction: string,
  schema: any
): Promise<{ response: any; modelUsed: string }> {
  const candidateModels = [
    { name: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.MEDIUM },
    { name: 'gemini-3.1-flash-lite', thinkingLevel: null },
  ];
  let lastError: unknown = null;

  for (let i = 0; i < candidateModels.length; i++) {
    const candidate = candidateModels[i];
    try {
      const config: Record<string, any> = {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: schema,
      };
      if (candidate.thinkingLevel) {
        config.thinkingConfig = { thinkingLevel: candidate.thinkingLevel };
      }

      const response = await ai.models.generateContent({
        model: candidate.name,
        contents,
        config,
      });
      return { response, modelUsed: candidate.name };
    } catch (err: any) {
      lastError = err;
      const msg = String(err?.message || '').toLowerCase();
      const status = Number(err?.status || err?.statusCode || err?.code || 0);

      if (msg.includes('api_key_invalid') || msg.includes('api key not valid') || status === 401) {
        throw err;
      }

      const canFallback =
        status === 403 ||
        status === 404 ||
        status === 429 ||
        status === 500 ||
        status === 502 ||
        status === 503 ||
        status === 504 ||
        msg.includes('permission_denied') ||
        msg.includes('permission denied') ||
        msg.includes('404') ||
        msg.includes('429') ||
        msg.includes('503') ||
        msg.includes('unavailable') ||
        msg.includes('high demand') ||
        msg.includes('resource_exhausted') ||
        msg.includes('not_found') ||
        msg.includes('not found') ||
        msg.includes('no longer available') ||
        msg.includes('not supported');

      if (canFallback && i < candidateModels.length - 1) {
        if (status === 429 || status === 503) {
          await new Promise((r) => setTimeout(r, 400 * (i + 1)));
        }
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

app.post('/api/summarize', async (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');

  let heartbeatTimer: NodeJS.Timeout | null = null;
  const startHeartbeat = () => {
    res.status(200);
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }
    heartbeatTimer = setInterval(() => {
      if (!res.writableEnded) {
        res.write(' ');
      }
    }, 5000);
  };

  const stopHeartbeat = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  try {
    const {
      audioBase64,
      mimeType,
      screenFrames = [],
      visualImagesForFusion = [],
      imageDataUrl,
      overrideCategory,
      paparanKnowledge = [],
      ocrKnowledge = [],
      transcribeKnowledge = [],
      liveTranscriptText,
      unifiedContext,
      metadata,
      chunkIndex = 0,
      totalChunks = 1,
      previousSummaries = [],
      mode = 'single',
      customGeminiApiKey,
    } = req.body || {};

    const ai = getGeminiClient(customGeminiApiKey);

    const glossaryHint = metadata?.customGlossary?.trim()
      ? metadata.customGlossary.trim()
      : 'Kadiskomlekau, Sesdiskomlekau, Diskomlekau, Subdisrudal, Kasubdis, Kasatkomlek, Kabag, Kemhan, Mabesau, TNI AU, Vicon';

    // 1. AUTONOMOUS MULTI-MODAL VISION ROUTER
    if (mode === 'autonomous_vision') {
      if (!imageDataUrl || typeof imageDataUrl !== 'string') {
        res.status(400).end(JSON.stringify({ error: 'Data foto tidak ditemukan.' }));
        return;
      }
      startHeartbeat();
      const img = parseDataUrlImage(imageDataUrl);
      const forcedCategoryInstruction = overrideCategory
        ? `klasifikasikan wajib sebagai "${overrideCategory}" sesuai instruksi operator`
        : `klasifikasikan secara OTOMATIS ke dalam salah satu dari 3 kategori berikut:
1. "OCR_UNDANGAN": Jika foto berupa surat undangan rapat, nota dinas, telegram, jadwal kegiatan, atau daftar hadir. Ekstrak otomatis judulKegiatan, hariTanggal, pukul, tempat, pimpinanRapat, pesertaRapat, serta nomor/tanggal surat rujukan dan agenda via OCR secara lengkap.
2. "MATERI_PAPARAN": Jika foto berupa slide presentasi, layar proyektor, diagram teknis, tabel spesifikasi, atau papan tulis. Ekstrak SELURUH teks, substansi, spesifikasi teknis, parameter angka, baris tabel, grafik, poin-poin, dan data kuantitatif ke dalam \`extractedKnowledge\` secara komprehensif sesuai kepadatan isi gambar (jangan memangkas data penting), serta susun \`isiKegiatanDraft\` dengan format "1. [Dasar/Konteks]\\n\\n2. Hasil Rapat:\\na. ...".
3. "DOKUMENTASI_KEGIATAN": Jika foto berupa situasi ruang rapat, personel di lapangan, atau kegiatan fisik.`;

      const slideKnowledgeStr =
        Array.isArray(paparanKnowledge) && paparanKnowledge.length > 0
          ? `\nPengetahuan Slide Paparan Sesi Ini Sebelumnya:\n${paparanKnowledge.join('\n')}`
          : '';

      const visionPrompt = `Analisis foto baru ini menggunakan Autonomous Multi-Modal Vision Router AEGIS-BRIEF, dan ${forcedCategoryInstruction}.
Ekstrak HANYA informasi yang benar-benar tertulis atau terlihat pada foto ini secara detil dan menyeluruh sesuai banyaknya isi gambar (tanpa mengarang).${slideKnowledgeStr}
Glosarium Istilah (referensi ejaan jika relevan): ${glossaryHint}
Pada \`isiKegiatanDraft\`, JANGAN tulis ulang judul "Dasar Rapat:" dan JANGAN pakai markdown (**bold**). Gunakan struktur:
1. [Konteks & pokok bahasan/nomor rujukan yang terlihat pada gambar]

2. Hasil Rapat:
a. [Rincian fakta/data/tabel/poin dari gambar — sesuaikan banyaknya sub-poin dengan banyaknya informasi pada gambar]`;

      const { response, modelUsed } = await callGeminiWithSchemaFallback(
        ai,
        {
          parts: [
            { inlineData: { mimeType: img.mimeType, data: img.data } },
            { text: visionPrompt },
          ],
        },
        SYSTEM_INSTRUCTION,
        VISION_ROUTER_SCHEMA
      );
      stopHeartbeat();
      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText);
      if (parsed.isiKegiatanDraft) {
        parsed.isiKegiatanDraft = normalizeServerIsiKegiatanSpacing(parsed.isiKegiatanDraft);
      }
      if (overrideCategory) {
        parsed.category = overrideCategory;
      } else if (
        parsed.category !== 'OCR_UNDANGAN' &&
        parsed.category !== 'MATERI_PAPARAN' &&
        parsed.category !== 'DOKUMENTASI_KEGIATAN'
      ) {
        parsed.category = 'DOKUMENTASI_KEGIATAN';
      }
      parsed.modelUsed = modelUsed;
      res.end(JSON.stringify(parsed));
      return;
    }

    // 2. UNIFIED CROSS-MODAL FUSION ENGINE (Adaptive Depth Proportional to Data Volume)
    if (mode === 'cross_modal_fusion' && unifiedContext) {
      startHeartbeat();

      const audioSegmentsArr = Array.isArray(unifiedContext.audioStreamData)
        ? unifiedContext.audioStreamData
        : [];
      const ocrArr = Array.isArray(unifiedContext.ocrUndanganData)
        ? unifiedContext.ocrUndanganData
        : [];
      const slideArr = Array.isArray(unifiedContext.materiPaparanData)
        ? unifiedContext.materiPaparanData
        : [];
      const docObsArr = Array.isArray(unifiedContext.dokumentasiKegiatanData?.visualObservations)
        ? unifiedContext.dokumentasiKegiatanData.visualObservations
        : [];

      const totalDurationSec = audioSegmentsArr.reduce(
        (sum: number, seg: any) => sum + (Number(seg?.durationSec) || 0),
        0
      );
      const liveTextStr =
        typeof liveTranscriptText === 'string' ? liveTranscriptText.trim() : '';
      const transcribeArr = Array.isArray(transcribeKnowledge) ? transcribeKnowledge : [];

      const textChars =
        audioSegmentsArr.reduce(
          (sum: number, seg: any) =>
            sum +
            String(seg?.transcript || '').length +
            String(seg?.isiKegiatanSummary || '').length,
          0
        ) +
        ocrArr.reduce((sum: number, o: any) => sum + String(o?.extractedText || '').length, 0) +
        slideArr.reduce(
          (sum: number, s: any) =>
            sum +
            String(s?.extractedKnowledge || '').length +
            String(s?.isiKegiatanDraft || '').length,
          0
        ) +
        docObsArr.reduce((sum: number, d: any) => sum + String(d?.observation || '').length, 0) +
        Math.max(liveTextStr.length, transcribeArr.join('\n').length);

      const fusionImages = Array.isArray(visualImagesForFusion)
        ? visualImagesForFusion.filter(
            (img: any) => typeof img?.dataUrl === 'string' && img.dataUrl.length > 50
          )
        : [];

      const visualCount = Math.max(
        ocrArr.length + slideArr.length + docObsArr.length,
        fusionImages.length
      );

      const detailGuidance = computeDetailGuidance({
        audioSegments: audioSegmentsArr.length,
        totalDurationSec,
        textChars,
        visualCount,
      });

      const liveTranscriptBlock = liveTextStr
        ? `\n6. TRANSKRIP TAMBAHAN / LIVE BROWSER TRANSCRIPT:\n${liveTextStr}\n`
        : '';

      const fusionPrompt = `Terapkan Penalaran Analitis Mendalam & Fusi Lintas-Modal (Cross-Modal Fusion) atas seluruh data sesi rapat berikut.

${detailGuidance}

=== PAYLOAD KONTEKS MULTI-MODAL SESI AKTIF ===
1. DATA STREAM AUDIO (${audioSegmentsArr.length} segmen — transkrip & ringkasan kronologis):
${JSON.stringify(audioSegmentsArr, null, 2)}

2. DATA PINDAIAN UNDANGAN (OCR_UNDANGAN — rujukan otoritatif nomor/tanggal surat dasar, judul, waktu, tempat, pimpinan, peserta & ejaan):
${JSON.stringify(ocrArr, null, 2)}

3. DATA PINDAIAN SLIDE / MATERI PAPARAN (MATERI_PAPARAN — rujukan otoritatif spesifikasi teknis, angka, tabel, grafik & poin presentasi):
${JSON.stringify(slideArr, null, 2)}

4. DATA DOKUMENTASI KEGIATAN LAPANGAN (DOKUMENTASI_KEGIATAN):
${JSON.stringify(unifiedContext.dokumentasiKegiatanData || {}, null, 2)}

5. METADATA RAPAT SAAT INI:
${JSON.stringify(unifiedContext.currentMetadata || metadata || {}, null, 2)}
${liveTranscriptBlock}
Glosarium Referensi Ejaan (gunakan hanya jika sesuai konteks rapat): ${glossaryHint}

Instruksi Format & Kedalaman Wajib:
- Lakukan penyilangan data (cross-verify) antara seluruh fakta/angka yang disebutkan lisan di audio/transkrip dengan rincian tabel/grafik/teks pada OCR_UNDANGAN dan MATERI_PAPARAN.
- Susun \`isiKegiatan\` TEPAT untuk diletakkan di bawah judul "Dasar Rapat:" (JANGAN ulangi kata "Dasar Rapat:" di awal, dan JANGAN gunakan tanda markdown \`**\`):
  1. [Dasar rujukan formal surat/telegram/undangan bila ada, latar belakang, tujuan, serta pokok bahasan rapat.]

  2. Hasil Rapat:
  a. [Judul Topik 1]: [Uraian detil & mendalam beserta angka/spesifikasi/argumen/tanggapan...]

  b. [Judul Topik 2]: [Uraian detil & mendalam...]
  (Teruskan c., d., e., ... sesuai banyaknya topik & data rapat! Gunakan butir "-" bila terdapat rincian enumeratif. Jika data sangat singkat, cukup 1 paragraf padat atau 1–2 sub-poin singkat tanpa halusinasi.)
- Isi juga \`detailedResume\` dengan resume menyeluruh yang mempertahankan seluruh rincian penting, dan \`correlationAnalysis\` untuk menjelaskan keterkaitan audio vs gambar/slide (kosongkan "" jika tidak ada gambar).
- Semua field metadata yang tidak ada di sumber wajib dikosongkan (\`""\`).`;

      const contents: any =
        fusionImages.length > 0
          ? {
              parts: [
                ...fusionImages.slice(0, 4).flatMap((imgItem: any) => {
                  const parsedImg = parseDataUrlImage(imgItem.dataUrl);
                  return [
                    { text: `[Lampiran Visual: ${imgItem.label || 'Gambar Sesi'}]` },
                    { inlineData: { mimeType: parsedImg.mimeType, data: parsedImg.data } },
                  ];
                }),
                { text: fusionPrompt },
              ],
            }
          : fusionPrompt;

      const { response, modelUsed } = await callGeminiWithSchemaFallback(
        ai,
        contents,
        SYSTEM_INSTRUCTION,
        REPORT_RESPONSE_SCHEMA
      );
      stopHeartbeat();
      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText);
      if (parsed.isiKegiatan) {
        parsed.isiKegiatan = normalizeServerIsiKegiatanSpacing(parsed.isiKegiatan);
      }
      parsed.modelUsed = modelUsed;
      res.end(JSON.stringify(parsed));
      return;
    }

    // 3. SYNTHESIZE MULTIPLE AUDIO CHUNKS + MATERI_PAPARAN + OCR_UNDANGAN CONTEXT
    if (mode === 'synthesize' && Array.isArray(previousSummaries) && previousSummaries.length > 0) {
      startHeartbeat();
      const slideContextStr =
        Array.isArray(paparanKnowledge) && paparanKnowledge.length > 0
          ? `\n\nKONTEKS MATERI PAPARAN / SLIDE PRESENTASI SESI INI (MATERI_PAPARAN):\n${paparanKnowledge.join('\n---\n')}`
          : '';
      const ocrContextStr =
        Array.isArray(ocrKnowledge) && ocrKnowledge.length > 0
          ? `\n\nKONTEKS PINDAIAN UNDANGAN SESI INI (OCR_UNDANGAN):\n${ocrKnowledge.join('\n---\n')}`
          : '';
      const transcribeContextStr =
        Array.isArray(transcribeKnowledge) && transcribeKnowledge.length > 0
          ? `\n\nKONTEKS TRANSKRIP AUDIO SESI INI:\n${transcribeKnowledge.join('\n---\n')}`
          : '';
      const unifiedContextStr = unifiedContext
        ? `\n\nUNIFIED MULTI-MODAL SESSION CONTEXT:\n${JSON.stringify(unifiedContext, null, 2)}`
        : '';

      const summariesJson = JSON.stringify(previousSummaries, null, 2);
      const detailGuidance = computeDetailGuidance({
        audioSegments: previousSummaries.length,
        totalDurationSec: previousSummaries.length * 300,
        textChars:
          summariesJson.length +
          slideContextStr.length +
          ocrContextStr.length +
          transcribeContextStr.length,
        visualCount:
          (Array.isArray(paparanKnowledge) ? paparanKnowledge.length : 0) +
          (Array.isArray(ocrKnowledge) ? ocrKnowledge.length : 0),
      });

      const combinedPrompt = `Gabungkan hasil ekstraksi dari ${previousSummaries.length} segmen rekaman rapat sesi ini beserta pindaian OCR_UNDANGAN, MATERI_PAPARAN, dan transkrip menjadi SATU laporan notulensi utuh yang sangat detil dan komprehensif (tanpa memangkas substansi penting maupun mengarang fakta).

${detailGuidance}

${summariesJson}${ocrContextStr}${slideContextStr}${transcribeContextStr}${unifiedContextStr}

Glosarium Referensi Ejaan: ${glossaryHint}

Susun \`isiKegiatan\` TEPAT di bawah judul "Dasar Rapat:" (TANPA mengulang "Dasar Rapat:" dan TANPA markdown \`**\`) dengan format:
1. [Dasar rujukan formal, konteks & pokok bahasan rapat]

2. Hasil Rapat:
a. [Topik 1]: [Uraian detil...]

b. [Topik 2]: [Uraian detil...]
(dst. sesuai seluruh topik aktual yang dibahas).`;

      const { response, modelUsed } = await callGeminiWithSchemaFallback(
        ai,
        combinedPrompt,
        SYSTEM_INSTRUCTION,
        REPORT_RESPONSE_SCHEMA
      );
      stopHeartbeat();
      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText);
      if (parsed.isiKegiatan) {
        parsed.isiKegiatan = normalizeServerIsiKegiatanSpacing(parsed.isiKegiatan);
      }
      parsed.modelUsed = modelUsed;
      res.end(JSON.stringify(parsed));
      return;
    }

    // 4. SINGLE AUDIO CHUNK OR LIVE TRANSCRIPT (+ OCR_UNDANGAN, MATERI_PAPARAN & SCREEN FRAMES)
    const liveText =
      typeof liveTranscriptText === 'string' && liveTranscriptText.trim().length > 0
        ? liveTranscriptText.trim()
        : '';
    const hasAudio = typeof audioBase64 === 'string' && audioBase64.length > 0;

    if (!hasAudio && !liveText) {
      res.status(400).end(
        JSON.stringify({
          error:
            'Data audio tidak ditemukan dalam permintaan. Pastikan rekaman, transkrip live, atau file audio valid.',
        })
      );
      return;
    }

    startHeartbeat();

    const parts: any[] = [];
    if (liveText) {
      parts.push({
        text: `Transkrip Live Rapat (Segmen ${chunkIndex + 1}/${totalChunks}):\n${liveText}`,
      });
    } else if (hasAudio) {
      const normalizedMimeType = normalizeAudioMimeType(mimeType);
      parts.push({
        inlineData: {
          mimeType: normalizedMimeType,
          data: audioBase64,
        },
      });
    }

    let attachedFramesCount = 0;
    if (Array.isArray(screenFrames) && screenFrames.length > 0) {
      screenFrames.slice(0, 4).forEach((frameDataUrl: string) => {
        if (typeof frameDataUrl === 'string' && frameDataUrl.length > 50) {
          const img = parseDataUrlImage(frameDataUrl);
          parts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.data,
            },
          });
          attachedFramesCount += 1;
        }
      });
    }

    const slideContextStr =
      Array.isArray(paparanKnowledge) && paparanKnowledge.length > 0
        ? `\nKonteks Materi Slide Paparan (MATERI_PAPARAN — silangkan data angka/spesifikasi teknis dengan suara lisan):\n${paparanKnowledge.join('\n')}`
        : '';

    const ocrContextStr =
      Array.isArray(ocrKnowledge) && ocrKnowledge.length > 0
        ? `\nKonteks Pindaian Undangan (OCR_UNDANGAN — gunakan sebagai rujukan ejaan resmi Nomor Surat/Dasar, Judul, Waktu, Tempat, Pimpinan & Peserta):\n${ocrKnowledge.join('\n')}`
        : '';

    const prevTranscribeStr =
      Array.isArray(transcribeKnowledge) && transcribeKnowledge.length > 0
        ? `\nKonteks Transkrip Segmen Sebelumnya (untuk kesinambungan alur bahasan):\n${transcribeKnowledge.slice(-3).join('\n---\n')}`
        : '';

    const currentTitleHint = metadata?.judulKegiatan?.trim()
      ? `\nJudul Kegiatan Sesi Ini (dari Undangan/Input): ${metadata.judulKegiatan.trim()}`
      : '';

    // Estimate duration from audio base64 size (~32kbps opus ≈ 4KB/sec -> ~5.3KB base64/sec) if raw audio
    const estAudioSec = hasAudio ? Math.round(audioBase64.length / 5300) : Math.round(liveText.length / 14);
    const detailGuidance = computeDetailGuidance({
      audioSegments: Math.max(1, Number(totalChunks) || 1),
      totalDurationSec: estAudioSec,
      textChars: liveText.length + slideContextStr.length + ocrContextStr.length,
      visualCount:
        attachedFramesCount +
        (Array.isArray(paparanKnowledge) ? paparanKnowledge.length : 0) +
        (Array.isArray(ocrKnowledge) ? ocrKnowledge.length : 0),
    });

    parts.push({
      text: `Transkripsikan secara lengkap, saring basa-basi lisan, pertahankan seluruh fakta penting/angka/spesifikasi/nama/jadwal/keputusan, dan terapkan Penalaran Analitis Mendalam (Cross-Modal Fusion) antara rekaman/transkrip suara rapat ini dengan data OCR_UNDANGAN serta MATERI_PAPARAN sesi ini.${currentTitleHint}
Bagian Rekaman: ${chunkIndex + 1} dari ${totalChunks}.
${detailGuidance}
Glosarium Referensi Ejaan: ${glossaryHint}.${ocrContextStr}${slideContextStr}${prevTranscribeStr}
Susun \`isiKegiatan\` TEPAT di bawah label "Dasar Rapat:" (JANGAN ulangi kata "Dasar Rapat:" dan JANGAN pakai markdown \`**\`) dengan format:
1. [Dasar rujukan formal bila ada, konteks & pokok bahasan segmen/rapat]

2. Hasil Rapat:
a. [Topik 1]: [Uraian detil & mendalam sesuai banyaknya materi pada audio/gambar...]
(Tambahkan sub-poin b., c., d., ... secara proporsional dengan banyaknya informasi aktual). Hasilkan JSON lengkap sesuai skema.`,
    });

    const { response, modelUsed } = await callGeminiWithSchemaFallback(
      ai,
      { parts },
      SYSTEM_INSTRUCTION,
      REPORT_RESPONSE_SCHEMA
    );

    stopHeartbeat();
    const rawText = (response.text ?? '{}').trim();
    const parsed = JSON.parse(rawText);
    if (parsed.isiKegiatan) {
      parsed.isiKegiatan = normalizeServerIsiKegiatanSpacing(parsed.isiKegiatan);
    }
    parsed.modelUsed = modelUsed;
    res.end(JSON.stringify(parsed));
  } catch (error: any) {
    stopHeartbeat();
    console.error('Gemini API Error:', error);
    const { statusCode, message } = formatGeminiError(error);
    if (!res.headersSent) {
      res.status(statusCode);
    }
    res.end(
      JSON.stringify({
        error: message,
      })
    );
  }
});

app.all('/api/*', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/json');
  res.status(404).json({
    error: `Endpoint API tidak ditemukan: ${req.method} ${req.originalUrl}`,
  });
});

app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (err) {
    res.setHeader('Content-Type', 'application/json');
    res.status(400).json({
      error:
        err?.type === 'entity.too.large'
          ? 'Ukuran data terlalu besar untuk dikirim sekaligus.'
          : err?.message || 'Permintaan tidak valid.',
    });
    return;
  }
  next();
});

async function startServer() {
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/manifest.webmanifest') {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    } else if (req.path === '/sw.js') {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Service-Worker-Allowed', '/');
    }
    next();
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AEGIS-BRIEF DISKOMLEKAU Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
