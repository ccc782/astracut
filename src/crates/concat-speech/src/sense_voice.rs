// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Jareer Abdullah

//! SenseVoice Small: captions that hear Chinese first, and its neighbours.
//!
//! FunAudioLLM's model (MIT; credited in THIRD_PARTY_NOTICES.md), as the
//! int8 ONNX export k2-fsa publishes for sherpa-onnx: one graph with a CTC
//! head, and the SentencePiece vocabulary as `tokens.txt`. Everything
//! around the graph is ours:
//!
//! 1. **Features** ([`Fbank`]): Kaldi's fbank as the model was trained with
//!    it - a 25 ms Hamming window every 10 ms, the DC offset removed,
//!    pre-emphasis 0.97, 80 Slaney mel filters over the power spectrum,
//!    logged - then stacked seven frames at a time every six ([`lfr`]) and
//!    normalised with the means and deviations the graph carries in its
//!    metadata.
//! 2. **The graph** on the platform's accelerator where it has one: 560
//!    numbers every 60 ms in, one logit row per vocabulary entry every
//!    60 ms out.
//! 3. **Greedy CTC** ([`SenseVoice::decode`]): each frame's best entry,
//!    repeats and the blank dropped.
//! 4. **Words** ([`words_of`]): tokens gathered up to the punctuation, each
//!    sentence timed from its first token's frame to its last's.
//!
//! It hears Chinese, Cantonese, English, Japanese and Korean, and the
//! language is the one asked for or Chinese by default: the model is *not*
//! left to guess, because its own guess on a mixed track drifts mid-clip.
//!
//! Long sound is heard in windows of [`WINDOW`] seconds laid end to end.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use concat_core::Halt;
use concat_host::AppDirs;
use concat_infer::ort::value::{Tensor, TensorRef};
use concat_infer::{Model, Options};
use realfft::RealFftPlanner;

use crate::DownloadProgress;
use crate::words::{Recogniser, Word};

/// The model's id, as Settings and a request name it.
pub const ID: &str = "sense-voice-small";

/// The languages it hears, by the codes of [`crate::transcribe::LANGUAGES`].
pub const LANGUAGES: &[&str] = &["zh", "yue", "en", "ja", "ko"];

/// Whether it hears `language`.
pub fn covers(language: &str) -> bool {
    LANGUAGES.contains(&language)
}

/// One file of the model, as the mirror and the table name it.
struct KnownModel {
    /// What the file is called on the mirror: the model's name and the
    /// file's own, so it never collides on the flat release.
    id: &'static str,
    /// What it is called on disk.
    local: &'static str,
    upstream: &'static str,
    bytes: u64,
    sha256: &'static str,
}

/// The k2-fsa export, pinned to the Hugging Face commit the digests were
/// taken at. Smallest last, so a torn download costs the most.
const FILES: &[KnownModel] = &[
    KnownModel {
        id: "sense-voice-small-tokens.txt",
        local: "tokens.txt",
        upstream: "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt",
        bytes: 315_894,
        sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
    },
    KnownModel {
        id: "sense-voice-small-model.int8.onnx",
        local: "model.int8.onnx",
        upstream: "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx",
        bytes: 239_233_841,
        sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
    },
];

/// The whole model's size, for the settings row.
pub const BYTES: u64 = 315_894 + 239_233_841;

/// Where it lives: beside the whisper models, in a folder of its own.
pub fn folder(dirs: &AppDirs) -> PathBuf {
    dirs.data.join("whisper-models").join("sense-voice-small")
}

/// Whether every file is on disk, whole.
pub fn installed(dirs: &AppDirs) -> bool {
    let dir = folder(dirs);
    FILES.iter().all(|file| {
        std::fs::metadata(dir.join(file.local)).is_ok_and(|meta| meta.len() == file.bytes)
    })
}

/// The biggest file's name and addresses, for a person who fetches it in
/// their browser; see [`crate::Transcriber::model_sources`].
pub fn sources() -> (String, Vec<String>) {
    let file = &FILES[FILES.len() - 1];
    (
        file.id.to_owned(),
        concat_host::models::sources(file.id, file.upstream),
    )
}

/// Fetches whatever of the model is not on disk yet, file by file, each to
/// a `.part` renamed when whole and checked, reporting the bytes of the
/// whole as one download. Blocks: run it on its own thread.
pub fn download(
    dirs: &AppDirs,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(DownloadProgress),
) -> Result<(), Halt> {
    concat_vision::runtime::ready()?;
    let dir = folder(dirs);
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("could not create {}: {error}", dir.display()))?;
    let mut before: u64 = 0;
    for file in FILES {
        let target = dir.join(file.local);
        if std::fs::metadata(&target).is_ok_and(|meta| meta.len() == file.bytes) {
            before += file.bytes;
            continue;
        }
        let partial = dir.join(format!("{}.part", file.local));
        let so_far = before;
        crate::fetch_model(
            file.id,
            file.upstream,
            &partial,
            ID,
            file.bytes,
            file.sha256,
            cancel,
            &mut |report: DownloadProgress| {
                progress(DownloadProgress {
                    id: ID.to_owned(),
                    received: so_far + report.received.min(file.bytes),
                    total: BYTES,
                    unpacking: false,
                    done: false,
                });
            },
        )?;
        std::fs::rename(&partial, &target)
            .map_err(|error| format!("could not finish {}: {error}", target.display()))?;
        before += file.bytes;
        if cancel.load(Ordering::Relaxed) {
            return Err(Halt::Cancelled);
        }
    }
    progress(DownloadProgress {
        id: ID.to_owned(),
        received: BYTES,
        total: BYTES,
        unpacking: false,
        done: true,
    });
    Ok(())
}

/// Removes the model's files, closing it first where it is open.
pub fn delete(dirs: &AppDirs) -> Result<(), String> {
    let dir = folder(dirs);
    concat_infer::forget(&dir);
    std::fs::remove_dir_all(&dir)
        .map_err(|error| format!("could not remove {}: {error}", dir.display()))
}

// ── Features ─────────────────────────────────────────────────────────────

const RATE: usize = 16_000;
const FRAME_LEN: usize = 400;
const FRAME_SHIFT: usize = 160;
const N_FFT: usize = 512;
const MELS: usize = 80;
const PREEMPH: f32 = 0.97;
const LOG_FLOOR: f32 = 1.192_092_9e-7;
const LOW_HZ: f64 = 20.0;

/// Kaldi's fbank, set up once.
pub struct Fbank {
    window: Vec<f32>,
    filters: Vec<(usize, Vec<f32>)>,
    fft: std::sync::Arc<dyn realfft::RealToComplex<f32>>,
}

impl Default for Fbank {
    fn default() -> Self {
        Self::new()
    }
}

impl Fbank {
    /// The front end the model was trained with.
    pub fn new() -> Fbank {
        let window = (0..FRAME_LEN)
            .map(|i| {
                0.54 - 0.46
                    * (2.0 * std::f64::consts::PI * i as f64 / (FRAME_LEN - 1) as f64).cos()
            })
            .map(|w| w as f32)
            .collect();
        Fbank {
            window,
            filters: mel_filters(),
            fft: RealFftPlanner::<f32>::new().plan_fft_forward(N_FFT),
        }
    }

    /// `MELS` rows of `frames` each, row-major, and the count of frames.
    pub fn features(&self, pcm: &[f32]) -> (Vec<f32>, usize) {
        let frames = pcm.len().div_ceil(FRAME_SHIFT).max(1);
        let mut out = vec![0.0f32; MELS * frames];
        let half = (FRAME_LEN / 2) as isize;
        let mut input = self.fft.make_input_vec();
        let mut spectrum = self.fft.make_output_vec();
        let mut scratch = self.fft.make_scratch_vec();
        let mut power = vec![0.0f32; N_FFT / 2 + 1];
        let mut frame = vec![0.0f32; FRAME_LEN];
        for t in 0..frames {
            let centre = (t * FRAME_SHIFT) as isize;
            for (j, sample) in frame.iter_mut().enumerate() {
                let at = reflect(centre - half + j as isize, pcm.len());
                *sample = pcm.get(at).copied().unwrap_or(0.0);
            }
            let mean = frame.iter().sum::<f32>() / FRAME_LEN as f32;
            for sample in &mut frame {
                *sample -= mean;
            }
            // Kaldi pre-emphasises from the end back, so each sample is
            // taken off the one before it as it was.
            frame[0] *= 1.0 - PREEMPH;
            for i in (1..FRAME_LEN).rev() {
                frame[i] -= PREEMPH * frame[i - 1];
            }
            input.iter_mut().for_each(|x| *x = 0.0);
            for (j, &w) in self.window.iter().enumerate() {
                input[j] = frame[j] * w;
            }
            if self
                .fft
                .process_with_scratch(&mut input, &mut spectrum, &mut scratch)
                .is_err()
            {
                continue;
            }
            for (p, c) in power.iter_mut().zip(&spectrum) {
                *p = c.re * c.re + c.im * c.im;
            }
            for (mel, (first, weights)) in self.filters.iter().enumerate() {
                let energy: f32 = weights
                    .iter()
                    .zip(&power[*first..])
                    .map(|(w, p)| w * p)
                    .sum();
                out[mel * frames + t] = energy.max(LOG_FLOOR).ln();
            }
        }
        (out, frames)
    }
}

/// The index into `pcm` of `at`, a frame sample outside the sound read
/// from the edge reflected back in - Kaldi's own padding.
fn reflect(mut at: isize, len: usize) -> usize {
    if len == 0 {
        return 0;
    }
    let len = len as isize;
    while at < 0 {
        at = -at - 1;
    }
    while at >= len {
        at = 2 * len - 1 - at;
    }
    at.max(0) as usize
}

/// Hertz to mel on the Slaney scale: linear to 1 kHz, logarithmic above.
fn hz_to_mel(hz: f64) -> f64 {
    const F_SP: f64 = 200.0 / 3.0;
    const MIN_LOG_HZ: f64 = 1000.0;
    let min_log_mel = MIN_LOG_HZ / F_SP;
    let logstep = 6.4f64.ln() / 27.0;
    if hz >= MIN_LOG_HZ {
        min_log_mel + (hz / MIN_LOG_HZ).ln() / logstep
    } else {
        hz / F_SP
    }
}

fn mel_to_hz(mel: f64) -> f64 {
    const F_SP: f64 = 200.0 / 3.0;
    const MIN_LOG_HZ: f64 = 1000.0;
    let min_log_mel = MIN_LOG_HZ / F_SP;
    let logstep = 6.4f64.ln() / 27.0;
    if mel >= min_log_mel {
        MIN_LOG_HZ * ((mel - min_log_mel) * logstep).exp()
    } else {
        mel * F_SP
    }
}

/// Kaldi's `MELS` Slaney-normalised triangular filters, each as its first
/// FFT bin and its weights from there.
fn mel_filters() -> Vec<(usize, Vec<f32>)> {
    let bins = N_FFT / 2;
    let width = RATE as f64 / N_FFT as f64;
    let mel_low = hz_to_mel(LOW_HZ);
    let mel_high = hz_to_mel(RATE as f64 / 2.0);
    let delta = (mel_high - mel_low) / (MELS as f64 + 1.0);
    let mut out = Vec::with_capacity(MELS);
    for bin in 0..MELS {
        let left = mel_low + bin as f64 * delta;
        let centre = left + delta;
        let right = centre + delta;
        let mut first = usize::MAX;
        let mut weights = Vec::new();
        for k in 0..bins {
            let mel = hz_to_mel(k as f64 * width);
            if mel > left && mel < right {
                let shape = if mel <= centre {
                    (mel - left) / (centre - left)
                } else {
                    (right - mel) / (right - centre)
                };
                let norm = 2.0 / (mel_to_hz(right) - mel_to_hz(left));
                if first == usize::MAX {
                    first = k;
                }
                weights.push((shape * norm) as f32);
            } else if first != usize::MAX {
                break;
            }
        }
        if first == usize::MAX {
            first = 0;
        }
        out.push((first, weights));
    }
    out
}

/// The frames of `feat` (`mels` rows of `frames`) stacked `size` at a time
/// every `shift`, the last window padded with the last frame's own row.
fn lfr(
    feat: &[f32],
    frames: usize,
    mels: usize,
    size: usize,
    shift: usize,
) -> (Vec<f32>, usize) {
    let rows = frames.div_ceil(shift.max(1));
    let dim = mels * size;
    let mut out = vec![0.0f32; rows * dim];
    for (row, at) in (0..frames).step_by(shift.max(1)).enumerate() {
        for k in 0..size {
            let source = (at + k).min(frames - 1);
            for m in 0..mels {
                out[row * dim + k * mels + m] = feat[m * frames + source];
            }
        }
    }
    (out, rows)
}

// ── The recogniser ───────────────────────────────────────────────────────

/// The graph and its vocabulary, open.
pub struct SenseVoice {
    model: concat_infer::Shared,
    vocab: Vec<String>,
    meta: Meta,
    fbank: Fbank,
}

/// What the graph says about itself, read once when it is opened.
struct Meta {
    neg_mean: Vec<f32>,
    inv_std: Vec<f32>,
    lfr_size: usize,
    lfr_shift: usize,
    with_itn: i32,
    languages: [(&'static str, i32); 5],
}

fn lock(model: &concat_infer::Shared) -> Result<std::sync::MutexGuard<'_, Model>, String> {
    model
        .lock()
        .map_err(|_| "captions: the model is poisoned".to_owned())
}

/// Every frame this long: the LFR stacks six frames of 10 ms.
const FRAME_SECONDS: f64 = 0.06;

/// The longest stretch heard at once, in seconds.
pub const WINDOW: f64 = 30.0;

impl SenseVoice {
    /// Opens the model from its folder, or finds it open from an earlier
    /// run in this process.
    pub fn open(dirs: &AppDirs, loading: &mut dyn FnMut()) -> Result<SenseVoice, String> {
        let dir = folder(dirs);
        if !installed(dirs) {
            return Err("the Chinese captions model is not downloaded - see Settings".into());
        }
        let vocab = read_vocab(&dir.join("tokens.txt"))?;
        let mut told = false;
        let mut once = || {
            if !told {
                told = true;
                loading();
            }
        };
        let model = concat_infer::cached(&dir.join("model.int8.onnx"), OPTIONS, &mut once)?;
        let meta = {
            let model = lock(&model)?;
            let metadata = model
                .session()
                .metadata()
                .map_err(|error| format!("captions: the model's metadata: {error}"))?;
            let custom = |key: &str| metadata.custom(key).map(|value| value.to_owned());
            let number = |key: &str, default: i32| {
                custom(key)
                    .and_then(|value| value.trim().parse().ok())
                    .unwrap_or(default)
            };
            let floats = |key: &str| -> Vec<f32> {
                custom(key)
                    .map(|value| {
                        value
                            .split(',')
                            .filter_map(|part| part.trim().parse().ok())
                            .collect()
                    })
                    .unwrap_or_default()
            };
            Meta {
                neg_mean: floats("neg_mean"),
                inv_std: floats("inv_stddev"),
                lfr_size: number("lfr_window_size", 7).max(1) as usize,
                lfr_shift: number("lfr_window_shift", 6).max(1) as usize,
                with_itn: number("with_itn", 14),
                languages: [
                    ("zh", number("lang_zh", 3)),
                    ("yue", number("lang_yue", 7)),
                    ("en", number("lang_en", 4)),
                    ("ja", number("lang_ja", 11)),
                    ("ko", number("lang_ko", 12)),
                ],
            }
        };
        Ok(SenseVoice {
            model,
            vocab,
            meta,
            fbank: Fbank::new(),
        })
    }

    /// The graph's input for `pcm`: stacked, normalised features.
    fn front(&self, pcm: &[f32]) -> (Vec<f32>, usize, usize) {
        let (feat, frames) = self.fbank.features(pcm);
        let (mut stacked, rows) = lfr(
            &feat,
            frames,
            MELS,
            self.meta.lfr_size,
            self.meta.lfr_shift,
        );
        let dim = self.meta.lfr_size * MELS;
        if self.meta.neg_mean.len() >= dim && self.meta.inv_std.len() >= dim {
            for row in stacked.chunks_mut(dim) {
                for (i, value) in row.iter_mut().enumerate() {
                    *value = (*value + self.meta.neg_mean[i]) * self.meta.inv_std[i];
                }
            }
        }
        (stacked, rows, dim)
    }

    /// The tokens of `features`: `(vocabulary id, frame, confidence)`.
    fn decode(
        &self,
        features: &[f32],
        rows: usize,
        dim: usize,
        language: Option<&str>,
    ) -> Result<Vec<(usize, usize, f32)>, String> {
        let language = language
            .and_then(|code| {
                self.meta
                    .languages
                    .iter()
                    .find(|(known, _)| *known == code)
                    .map(|(_, id)| *id)
            })
            .unwrap_or(self.meta.languages[0].1);
        let (shape, data) = lock(&self.model)?.run(|session| {
            let fail = |error: concat_infer::ort::Error| format!("captions: sense voice: {error}");
            let outputs = session
                .run(concat_infer::ort::inputs![
                    TensorRef::from_array_view(([1usize, rows, dim], features)).map_err(fail)?,
                    Tensor::from_array(([1usize], vec![rows as i32])).map_err(fail)?,
                    Tensor::from_array(([1usize], vec![language])).map_err(fail)?,
                    Tensor::from_array(([1usize], vec![self.meta.with_itn])).map_err(fail)?,
                ])
                .map_err(fail)?;
            let (shape, data) = outputs[0].try_extract_tensor::<f32>().map_err(fail)?;
            let dims: Vec<usize> = shape.iter().map(|&d| d.max(0) as usize).collect();
            Ok((dims, data.to_vec()))
        })?;
        let [_, frames, entries] = shape[..] else {
            return Err(format!("captions: the model answered in shape {shape:?}"));
        };
        let mut tokens = Vec::new();
        let mut previous = usize::MAX;
        for t in 0..frames {
            let row = &data[t * entries..(t + 1) * entries];
            let mut best = 0usize;
            let mut top = f32::NEG_INFINITY;
            for (id, &value) in row.iter().enumerate() {
                if value > top {
                    top = value;
                    best = id;
                }
            }
            if best != 0 && best != previous {
                let mass: f64 = row.iter().map(|&value| ((value - top) as f64).exp()).sum();
                tokens.push((best, t, (1.0 / mass.max(1e-30)) as f32));
            }
            previous = best;
        }
        Ok(tokens)
    }
}

/// The encoder on the platform's accelerator where the runtime has one.
const OPTIONS: Options = Options {
    accelerate: cfg!(target_os = "windows"),
    threads: None,
};

/// `tokens.txt`: a piece and its id per line.
fn read_vocab(path: &Path) -> Result<Vec<String>, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("could not read {}: {error}", path.display()))?;
    let mut vocab: Vec<String> = Vec::new();
    for line in text.lines() {
        let Some((piece, id)) = line.rsplit_once(' ') else {
            continue;
        };
        let Ok(id) = id.trim().parse::<usize>() else {
            continue;
        };
        if vocab.len() <= id {
            vocab.resize(id + 1, String::new());
        }
        vocab[id] = piece.to_owned();
    }
    if vocab.is_empty() {
        return Err(format!("{} holds no vocabulary", path.display()));
    }
    Ok(vocab)
}

/// The marks that end a sentence, Latin or CJK.
const SENTENCE_ENDS: &[char] = &['。', '！', '？', '…', '.', '!', '?'];
/// The marks that end a clause.
const CLAUSE_ENDS: &[char] = &['，', '、', '；', '：', ',', ';', ':'];

impl Recogniser for SenseVoice {
    fn recognise(
        &mut self,
        pcm16k: &[f32],
        language: Option<&str>,
        cancel: &AtomicBool,
        progress: &mut dyn FnMut(f64),
    ) -> Result<Vec<Word>, Halt> {
        let step = (WINDOW * RATE as f64) as usize;
        let mut words = Vec::new();
        let mut at = 0;
        while at < pcm16k.len() {
            if cancel.load(Ordering::Relaxed) {
                return Err(Halt::Cancelled);
            }
            let end = (at + step).min(pcm16k.len());
            let piece = &pcm16k[at..end];
            let (features, rows, dim) = self.front(piece);
            let tokens = self.decode(&features, rows, dim, language)?;
            let offset = at as f64 / RATE as f64;
            let span = piece.len() as f64 / RATE as f64;
            words.extend(words_of(&tokens, &self.vocab, offset, span));
            progress(end as f64 / RATE as f64);
            at = end;
        }
        Ok(words)
    }
}

/// A sentence being gathered from the tokens.
struct Building {
    text: String,
    first: usize,
    last: usize,
    confidence: f32,
    count: usize,
}

impl Building {
    fn flush(&mut self, offset: f64, span: f64, out: &mut Vec<Word>) {
        let text = self.text.replace('\u{2581}', " ");
        let text = text.trim();
        if !text.is_empty() {
            let start = offset + self.first as f64 * FRAME_SECONDS;
            let end = (offset + (self.last + 1) as f64 * FRAME_SECONDS).min(offset + span);
            out.push(Word {
                start,
                end: end.max(start),
                text: text.to_owned(),
                confidence: (self.confidence / self.count.max(1) as f32).clamp(0.0, 1.0),
                keyword: false,
            });
        }
        self.text.clear();
        self.confidence = 0.0;
        self.count = 0;
    }
}

/// The sentences `tokens` spell, each from its first token's frame to its
/// last's: gathered up to a full stop, a clause mark once the sentence is
/// already long, or a screenful of characters. `offset` and `span` are the
/// window's place in the sound, in seconds.
fn words_of(tokens: &[(usize, usize, f32)], vocab: &[String], offset: f64, span: f64) -> Vec<Word> {
    let mut out = Vec::new();
    let mut building = Building {
        text: String::new(),
        first: 0,
        last: 0,
        confidence: 0.0,
        count: 0,
    };
    for &(id, frame, confidence) in tokens {
        let Some(piece) = vocab.get(id) else {
            continue;
        };
        // `<|zh|>`, `<|HAPPY|>`, `<|Speech|>`: the model's own marks, not
        // words. The emotion and event marks are dropped rather than shown.
        if piece.starts_with("<|") || (piece.starts_with('<') && piece.ends_with('>')) {
            continue;
        }
        let piece = piece.trim_start_matches('\u{2581}');
        if piece.trim().is_empty() {
            continue;
        }
        if building.text.is_empty() {
            building.first = frame;
        }
        building.text.push_str(piece);
        building.last = frame;
        building.confidence += confidence;
        building.count += 1;
        let chars = building.text.chars().count();
        let stop = piece.chars().any(|c| SENTENCE_ENDS.contains(&c));
        let clause = piece.chars().any(|c| CLAUSE_ENDS.contains(&c));
        if stop || (clause && chars >= 12) || chars >= 28 {
            building.flush(offset, span, &mut out);
        }
    }
    if !building.text.is_empty() {
        building.flush(offset, span, &mut out);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slaney_mels_round_trip_and_bend_at_a_kilohertz() {
        for hz in [0.0, 300.0, 999.0, 1000.0, 4000.0, 8000.0] {
            assert!((mel_to_hz(hz_to_mel(hz)) - hz).abs() < 1e-6, "{hz}");
        }
        assert!((hz_to_mel(1000.0) - 15.0).abs() < 1e-9);
    }

    #[test]
    fn every_mel_filter_starts_inside_the_spectrum_and_has_weight() {
        let filters = mel_filters();
        assert_eq!(filters.len(), MELS);
        for (first, weights) in filters {
            assert!(first < N_FFT / 2, "a filter starts past the bins");
            assert!(!weights.is_empty(), "a filter has no weight");
            assert!(first + weights.len() <= N_FFT / 2 + 1);
        }
    }

    #[test]
    fn lfr_stacks_seven_frames_every_six() {
        let frames = 20;
        let feat: Vec<f32> = (0..MELS * frames).map(|i| i as f32).collect();
        let (stacked, rows) = lfr(&feat, frames, MELS, 7, 6);
        assert_eq!(rows, 4);
        assert_eq!(stacked.len(), rows * 7 * MELS);
        // The first stack's first mel band is frame 0's own.
        assert_eq!(stacked[0], 0.0);
        // Its seventh frame is frame 6's, of mel band 0: the features are
        // laid out band by band, so that value is 6 itself.
        assert_eq!(stacked[6 * MELS], 6.0);
    }

    #[test]
    fn sentences_are_gathered_to_the_punctuation() {
        let vocab: Vec<String> = ["<unk>", "<|zh|>", "你", "好", "，", "世", "界", "。"]
            .iter()
            .map(|piece| piece.to_string())
            .collect();
        let tokens = [
            (1, 0, 0.9f32),
            (2, 1, 0.9),
            (3, 2, 0.9),
            (4, 3, 0.9),
            (5, 8, 0.9),
            (6, 9, 0.9),
            (7, 10, 0.9),
        ];
        let words = words_of(&tokens, &vocab, 0.0, 100.0);
        // A clause mark alone does not end a line: "你好，世界。" is one
        // short screen, ended where the full stop is.
        assert_eq!(words.len(), 1, "{words:?}");
        assert_eq!(words[0].text, "你好，世界。");
        assert!((words[0].start - 0.06).abs() < 1e-9);
        assert!((words[0].end - 0.66).abs() < 1e-9);
    }

    /// The real graph, heard through the real front end: set
    /// `ASTRACUT_SENSE_DIR` to a folder holding `whisper-models/sense-voice-small`
    /// and `ASTRACUT_SENSE_WAV` to a 16 kHz mono WAV, then run
    /// `cargo test -p concat-speech --features sense-voice real_audio -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs the downloaded model and a real WAV"]
    fn real_audio_is_heard_as_chinese_lines() {
        let root = std::env::var("ASTRACUT_SENSE_DIR").expect("ASTRACUT_SENSE_DIR");
        let wav = std::env::var("ASTRACUT_SENSE_WAV").expect("ASTRACUT_SENSE_WAV");
        let dirs = AppDirs::under(std::path::Path::new(&root));
        assert!(installed(&dirs), "no model under {root}");
        let samples = crate::transcribe::read_16k(&wav, 0.0, None, None).expect("the wav");
        let mut model = SenseVoice::open(&dirs, &mut || {}).expect("the model opens");
        let cancel = AtomicBool::new(false);
        let started = std::time::Instant::now();
        let words = model
            .recognise(&samples, Some("zh"), &cancel, &mut |_| {})
            .expect("a run");
        let seconds = samples.len() as f64 / RATE as f64;
        println!(
            "heard {} line(s) in {seconds:.1} s of sound in {:.1} s",
            words.len(),
            started.elapsed().as_secs_f64()
        );
        for word in &words {
            println!("{:7.2}-{:7.2}  {}", word.start, word.end, word.text);
        }
        assert!(!words.is_empty(), "nothing was heard");
        assert!(
            words.iter().any(|word| word.text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))),
            "no Chinese in what was heard"
        );
    }
}
