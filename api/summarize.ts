import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '4.5mb',
    },
  },
  maxDuration: 60,
};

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
    category: { type: Type.STRING },
    confidenceReason: { type: Type.STRING },
    judulKegiatan: { type: Type.STRING },
    hariTanggal: { type: Type.STRING },
    pukul: { type: Type.STRING },
    tempat: { type: Type.STRING },
    pimpinanRapat: { type: Type.STRING },
    pesertaRapat: { type: Type.STRING },
    extractedKnowledge: { type: Type.STRING },
    visualCorrelationNote: { type: Type.STRING },
    isiKegiatanDraft: { type: Type.STRING },
  },
  required: ['category', 'confidenceReason', 'extractedKnowledge', 'isiKegiatanDraft'],
};

const REPORT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    judulKegiatan: { type: Type.STRING },
    hariTanggal: { type: Type.STRING },
    pukul: { type: Type.STRING },
    pimpinanRapat: { type: Type.STRING },
    pesertaRapat: { type: Type.STRING },
    tempat: { type: Type.STRING },
    isiKegiatan: { type: Type.STRING },
    executiveSummary: { type: Type.STRING },
    correlationAnalysis: { type: Type.STRING },
    detailedResume: { type: Type.STRING },
    actionItems: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          task: { type: Type.STRING },
          pic: { type: Type.STRING },
          deadline: { type: Type.STRING },
        },
        required: ['task', 'pic', 'deadline'],
      },
    },
    cleanTranscript: { type: Type.STRING },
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

export default async function handler(req: any, res: any) {
  res.setHeader('Content-Type', 'application/json');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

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

    const trimmedCustom =
      typeof customGeminiApiKey === 'string' ? customGeminiApiKey.trim() : '';
    const apiKey = trimmedCustom || (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      return res.status(403).json({
        error:
          'GEMINI_API_KEY belum dikonfigurasi. Silakan periksa atau pilih API key di panel Settings > Secrets (AI Studio) atau Environment Variables (Vercel).',
      });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });

    const glossaryHint =
      metadata?.customGlossary ||
      'Diskomlekau, Kadiskomlekau, Sesdiskomlekau, Subdisrudal, Kasubdis, Kasatkomlek, Kabag, Kemhan, Mabesau';

    const candidateModels = [
      { name: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.MEDIUM },
      { name: 'gemini-3.1-flash-lite', thinkingLevel: null },
    ];

    const invokeModel = async (
      contents: any,
      schema: any
    ): Promise<{ response: any; modelUsed: string }> => {
      let lastErr: any;
      for (let i = 0; i < candidateModels.length; i++) {
        const candidate = candidateModels[i];
        try {
          const genConfig: Record<string, any> = {
            systemInstruction: SYSTEM_INSTRUCTION,
            responseMimeType: 'application/json',
            responseSchema: schema,
          };
          if (candidate.thinkingLevel) {
            genConfig.thinkingConfig = { thinkingLevel: candidate.thinkingLevel };
          }
          const response = await ai.models.generateContent({
            model: candidate.name,
            contents,
            config: genConfig,
          });
          return { response, modelUsed: candidate.name };
        } catch (err: any) {
          lastErr = err;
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
      throw lastErr;
    };

    if (mode === 'autonomous_vision') {
      if (!imageDataUrl || typeof imageDataUrl !== 'string') {
        return res.status(400).json({ error: 'Data foto tidak ditemukan.' });
      }
      const img = parseDataUrlImage(imageDataUrl);
      const slideContextStr =
        Array.isArray(paparanKnowledge) && paparanKnowledge.length > 0
          ? `\nMateri Slide Sesi Ini Sebelumnya: ${paparanKnowledge.join(' | ')}`
          : '';
      const prompt = `Klasifikasikan otomatis foto ini menjadi "OCR_UNDANGAN", "MATERI_PAPARAN", atau "DOKUMENTASI_KEGIATAN" (${overrideCategory ? `Wajib: ${overrideCategory}` : 'Otomatis'}). Ekstrak SELURUH substansi, nomor/tanggal surat rujukan, spesifikasi teknis, baris tabel, angka, dan isi yang terlihat pada foto secara detil sesuai kepadatan isi gambar tanpa mengarang.${slideContextStr} Glosarium: ${glossaryHint}. Pada \`isiKegiatanDraft\`, JANGAN tulis ulang "Dasar Rapat:" dan JANGAN pakai markdown (**bold**); gunakan format:
1. [Dasar/Konteks & pokok bahasan yang terlihat pada gambar]

2. Hasil Rapat:
a. [Rincian fakta/data/poin dari gambar — sesuaikan banyaknya sub-poin dengan banyaknya data pada gambar]`;
      const { response, modelUsed } = await invokeModel(
        {
          parts: [{ inlineData: { mimeType: img.mimeType, data: img.data } }, { text: prompt }],
        },
        VISION_ROUTER_SCHEMA
      );
      const parsed = JSON.parse((response.text ?? '{}').trim());
      if (parsed.isiKegiatanDraft) {
        parsed.isiKegiatanDraft = normalizeServerIsiKegiatanSpacing(parsed.isiKegiatanDraft);
      }
      if (overrideCategory) parsed.category = overrideCategory;
      parsed.modelUsed = modelUsed;
      return res.status(200).json(parsed);
    }

    if (mode === 'cross_modal_fusion' && unifiedContext) {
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

      const detailGuidance = computeDetailGuidance({
        audioSegments: audioSegmentsArr.length,
        totalDurationSec,
        textChars,
        visualCount: Math.max(
          ocrArr.length + slideArr.length + docObsArr.length,
          fusionImages.length
        ),
      });

      const liveTranscriptBlock = liveTextStr
        ? `\n6. TRANSKRIP TAMBAHAN / LIVE BROWSER TRANSCRIPT:\n${liveTextStr}\n`
        : '';

      const fusionPrompt = `Terapkan Penalaran Analitis Mendalam & Fusi Lintas-Modal atas seluruh input sesi aktif berikut.

${detailGuidance}

1. DATA STREAM AUDIO (${audioSegmentsArr.length} segmen): ${JSON.stringify(audioSegmentsArr)}
2. DATA PINDAIAN UNDANGAN (OCR_UNDANGAN): ${JSON.stringify(ocrArr)}
3. DATA PINDAIAN SLIDE / MATERI PAPARAN (MATERI_PAPARAN): ${JSON.stringify(slideArr)}
4. DATA DOKUMENTASI KEGIATAN: ${JSON.stringify(unifiedContext.dokumentasiKegiatanData || {})}
5. METADATA SAAT INI: ${JSON.stringify(unifiedContext.currentMetadata || metadata || {})}${liveTranscriptBlock}
Glosarium Referensi Ejaan: ${glossaryHint}

Susun \`isiKegiatan\` TEPAT di bawah label "Dasar Rapat:" (JANGAN ulangi kata "Dasar Rapat:" dan JANGAN pakai markdown \`**\`):
1. [Dasar rujukan formal surat/telegram/undangan bila ada, konteks & pokok bahasan rapat.]

2. Hasil Rapat:
a. [Judul Topik 1]: [Uraian detil & mendalam beserta angka/spesifikasi/tanggapan/kendala...]

b. [Judul Topik 2]: [Uraian detil & mendalam...]
(Teruskan c., d., e., ... sesuai banyaknya data dan topik aktual rapat! Sertakan juga \`detailedResume\` dan \`correlationAnalysis\` bila relevan.)`;

      const contents: any =
        fusionImages.length > 0
          ? {
              parts: [
                ...fusionImages.slice(0, 3).flatMap((imgItem: any) => {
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

      const { response, modelUsed } = await invokeModel(contents, REPORT_RESPONSE_SCHEMA);
      const parsed = JSON.parse((response.text ?? '{}').trim());
      if (parsed.isiKegiatan) {
        parsed.isiKegiatan = normalizeServerIsiKegiatanSpacing(parsed.isiKegiatan);
      }
      parsed.modelUsed = modelUsed;
      return res.status(200).json(parsed);
    }

    if (mode === 'synthesize' && Array.isArray(previousSummaries) && previousSummaries.length > 0) {
      const slideContextStr =
        Array.isArray(paparanKnowledge) && paparanKnowledge.length > 0
          ? `\nMateri Slide Paparan Sesi Ini:\n${paparanKnowledge.join('\n')}`
          : '';
      const ocrContextStr =
        Array.isArray(ocrKnowledge) && ocrKnowledge.length > 0
          ? `\nData Undangan (OCR_UNDANGAN):\n${ocrKnowledge.join('\n')}`
          : '';
      const transcribeContextStr =
        Array.isArray(transcribeKnowledge) && transcribeKnowledge.length > 0
          ? `\nTranskrip Audio Sesi Ini:\n${transcribeKnowledge.join('\n')}`
          : '';
      const summariesJson = JSON.stringify(previousSummaries);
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

      const prompt = `Gabungkan hasil ekstraksi ${previousSummaries.length} bagian rekaman sesi ini beserta materi slide paparan, undangan, dan transkrip menjadi satu Laporan Notulensi utuh yang detil dan proporsional.

${detailGuidance}

${summariesJson}${ocrContextStr}${slideContextStr}${transcribeContextStr}

Susun \`isiKegiatan\` TEPAT di bawah label "Dasar Rapat:" (TANPA mengulang "Dasar Rapat:" dan TANPA markdown \`**\`) dengan format:
1. [Dasar rujukan formal, konteks & pokok bahasan rapat]

2. Hasil Rapat:
a. [Topik 1]: [Uraian detil...]`;
      const { response, modelUsed } = await invokeModel(prompt, REPORT_RESPONSE_SCHEMA);
      const parsed = JSON.parse((response.text ?? '{}').trim());
      if (parsed.isiKegiatan) {
        parsed.isiKegiatan = normalizeServerIsiKegiatanSpacing(parsed.isiKegiatan);
      }
      parsed.modelUsed = modelUsed;
      return res.status(200).json(parsed);
    }

    const liveText =
      typeof liveTranscriptText === 'string' && liveTranscriptText.trim().length > 0
        ? liveTranscriptText.trim()
        : '';
    const hasAudio = typeof audioBase64 === 'string' && audioBase64.length > 0;

    if (!hasAudio && !liveText) {
      return res.status(400).json({
        error:
          'Data audio tidak ditemukan dalam permintaan. Pastikan rekaman, transkrip live, atau file audio valid.',
      });
    }

    const parts: any[] = [];
    if (liveText) {
      parts.push({
        text: `Transkrip Live Rapat (Segmen ${chunkIndex + 1}/${totalChunks}):\n${liveText}`,
      });
    } else if (hasAudio) {
      const baseMime = (mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
      const normalizedMimeType =
        baseMime === 'audio/x-m4a' || baseMime === 'audio/m4a'
          ? 'audio/mp4'
          : baseMime === 'audio/x-wav'
          ? 'audio/wav'
          : baseMime === 'audio/mp3'
          ? 'audio/mpeg'
          : baseMime || 'audio/webm';
      parts.push({ inlineData: { mimeType: normalizedMimeType, data: audioBase64 } });
    }

    let attachedFramesCount = 0;
    if (Array.isArray(screenFrames) && screenFrames.length > 0) {
      screenFrames.slice(0, 3).forEach((frameDataUrl: string) => {
        if (typeof frameDataUrl === 'string' && frameDataUrl.length > 50) {
          const img = parseDataUrlImage(frameDataUrl);
          parts.push({
            inlineData: { mimeType: img.mimeType, data: img.data },
          });
          attachedFramesCount += 1;
        }
      });
    }

    const slideContextStr =
      Array.isArray(paparanKnowledge) && paparanKnowledge.length > 0
        ? `\nIntegrasikan poin Materi Paparan sesi ini: ${paparanKnowledge.join(' | ')}`
        : '';
    const ocrContextStr =
      Array.isArray(ocrKnowledge) && ocrKnowledge.length > 0
        ? `\nGunakan rujukan ejaan & nomor surat Undangan (OCR_UNDANGAN): ${ocrKnowledge.join(' | ')}`
        : '';
    const prevTranscribeStr =
      Array.isArray(transcribeKnowledge) && transcribeKnowledge.length > 0
        ? `\nKonteks transkrip sebelumnya: ${transcribeKnowledge.slice(-2).join(' | ')}`
        : '';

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
      text: `Saring basa-basi lisan, pertahankan seluruh detail penting (angka, spesifikasi, jadwal, masukan, kendala, keputusan), dan susun laporan JSON lengkap. Bagian ${chunkIndex + 1}/${totalChunks}.
${detailGuidance}
Glosarium: ${glossaryHint}${ocrContextStr}${slideContextStr}${prevTranscribeStr}
Susun \`isiKegiatan\` TEPAT di bawah label "Dasar Rapat:" (JANGAN ulangi kata "Dasar Rapat:" dan JANGAN pakai markdown \`**\`):
1. [Dasar rujukan formal bila ada, konteks & pokok bahasan rapat]

2. Hasil Rapat:
a. [Topik 1]: [Uraian detil sesuai banyaknya data rapat...]`,
    });

    const { response, modelUsed } = await invokeModel({ parts }, REPORT_RESPONSE_SCHEMA);
    const parsed = JSON.parse((response.text ?? '{}').trim());
    if (parsed.isiKegiatan) {
      parsed.isiKegiatan = normalizeServerIsiKegiatanSpacing(parsed.isiKegiatan);
    }
    parsed.modelUsed = modelUsed;
    return res.status(200).json(parsed);
  } catch (error: any) {
    console.error('Vercel API Error:', error);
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
      return res.status(status === 401 ? 401 : 403).json({
        error:
          'Akses ditolak (Permission Denied / API key tidak valid). Periksa atau pilih ulang GEMINI_API_KEY di panel Settings > Secrets (AI Studio) atau Environment Variables (Vercel), dan pastikan izin akun serta proyek aktif.',
      });
    }

    if (
      status === 429 ||
      lower.includes('resource_exhausted') ||
      lower.includes('quota') ||
      lower.includes('rate limit') ||
      lower.includes('too many requests')
    ) {
      return res.status(429).json({
        error:
          'Kuota atau batas permintaan Gemini API tercapai (429). Coba lagi beberapa saat atau pilih API key dengan billing aktif di panel Settings > Secrets.',
      });
    }

    return res.status(status >= 400 && status < 600 ? status : 500).json({
      error: rawMsg || 'Gagal memproses data rapat.',
    });
  }
}
