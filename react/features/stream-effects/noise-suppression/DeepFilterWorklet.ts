import { leastCommonMultiple } from '../../base/util/math';

import {
    df_create as dfCreate,
    df_get_frame_length as dfGetFrameLength,
    df_process_frame as dfProcessFrame,
    initSync
} from './deepfilter/df';

/**
 * AudioWorkletGlobalScope has no {@code crypto}, while the Rust {@code getrandom} crate (used for hash map
 * seeds inside the model runtime) expects {@code crypto.getRandomValues}. Randomness is not security
 * relevant there, so a {@code Math.random} based stand-in is enough.
 */
if (typeof (globalThis as any).crypto === 'undefined') {
    (globalThis as any).crypto = {
        getRandomValues<T extends ArrayBufferView>(array: T): T {
            const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);

            for (let i = 0; i < bytes.length; i++) {
                bytes[i] = Math.floor(Math.random() * 256);
            }

            return array;
        }
    };
}

/**
 * Overload guard: window length, max share of time spent processing, and how many overloaded windows in a
 * row trigger the fallback.
 */
const OVERLOAD_WINDOW_MS = 2000;
const OVERLOAD_LOAD = 0.8;
const OVERLOAD_STRIKES = 2;

/**
 * Options passed from the main thread when the {@code AudioWorkletNode} is created.
 */
interface IDeepFilterProcessorOptions {

    /**
     * Attenuation limit in dB: how much noise may be removed at most. Lower values sound more natural.
     */
    attenLimDb: number;

    /**
     * DeepFilterNet3 ONNX model (DeepFilterNet3_onnx.tar.gz).
     */
    modelBytes: ArrayBuffer;

    /**
     * Disable the overload guard (offline rendering runs faster than real time and looks overloaded).
     */
    overloadGuard?: boolean;

    /**
     * Share of time spent processing above which a window counts as overloaded (default 0.8).
     */
    overloadLoad?: number;

    /**
     * Compiled-from-source DeepFilterNet WebAssembly (df_bg.wasm).
     */
    wasmBytes: ArrayBuffer;
}

/**
 * Chusoft: audio worklet which denoises an audio stream with DeepFilterNet3 ("Noise suppression Pro").
 * Mirrors {@code NoiseSuppressorWorklet} (RNNoise): the worklet receives 128 sample chunks, DeepFilterNet
 * works with frames of {@code df_get_frame_length()} samples (480 at 48 kHz), a circular buffer of their
 * least common multiple bridges the two. Requires a 48 kHz {@code AudioContext}.
 *
 * WebAssembly and the model can't be fetched from the AudioWorkletGlobalScope, so the main thread passes
 * their bytes in {@code processorOptions}. Until the model is ready the audio passes through unchanged.
 */
class DeepFilterWorklet extends AudioWorkletProcessor {
    /**
     * Pointer to the DeepFilterNet state in WebAssembly memory.
     */
    private _state = 0;

    private _ready = false;

    private _procNodeSampleRate = 128;

    private _frameLength = 480;

    private _circularBufferLength: number;

    private _circularBuffer: Float32Array;

    private _inputBufferLength = 0;

    private _denoisedBufferLength = 0;

    private _denoisedBufferIndx = 0;

    /**
     * Overload guard: share of wall time spent in {@code process()} measured over windows of
     * {@code OVERLOAD_WINDOW_MS}. If the device can't keep up, the worklet switches to pass-through and
     * tells the main thread, which replaces it with RNNoise instead of letting the audio stutter.
     */
    private _windowStart = Date.now();

    private _busyMs = 0;

    private _overloadStrikes = 0;

    private _bypass = false;

    private _overloadGuard: boolean;

    private _overloadLoad: number;

    /**
     * C'tor.
     *
     * @param {AudioWorkletNodeOptions} options - Node options with {@code IDeepFilterProcessorOptions}.
     */
    constructor(options?: AudioWorkletNodeOptions) {
        super();

        const { attenLimDb = 100, modelBytes, overloadGuard = true, overloadLoad = OVERLOAD_LOAD, wasmBytes }
            = (options?.processorOptions ?? {}) as IDeepFilterProcessorOptions;

        this._overloadGuard = overloadGuard;
        this._overloadLoad = overloadLoad;

        try {
            // Compiling synchronously is allowed off the main thread; addModule() would not wait for promises.
            initSync(wasmBytes);
            this._state = dfCreate(new Uint8Array(modelBytes), attenLimDb);
            this._frameLength = dfGetFrameLength(this._state);
            this._ready = true;
            this.port.postMessage({ type: 'ready' });
        } catch (error) {
            this.port.postMessage({
                type: 'error',
                message: String(error)
            });
        }

        this._circularBufferLength = leastCommonMultiple(this._procNodeSampleRate, this._frameLength);
        this._circularBuffer = new Float32Array(this._circularBufferLength);
    }

    /**
     * Worklet interface process method. Denoises mono PCM audio with DeepFilterNet.
     *
     * @param {Float32Array[]} inputs - Inputs connected to the node, 128 PCM samples per channel.
     * @param {Float32Array[]} outputs - Outputs to be filled.
     * @returns {boolean} - Keep the processor alive.
     */
    process(inputs: Float32Array[][], outputs: Float32Array[][]) {
        const inData = inputs[0]?.[0];
        const outData = outputs[0][0];

        if (!inData) {
            return true;
        }

        if (!this._ready || this._bypass) {
            outData.set(inData);

            return true;
        }

        const startedAt = Date.now();

        this._circularBuffer.set(inData, this._inputBufferLength);
        this._inputBufferLength += inData.length;

        for (; this._denoisedBufferLength + this._frameLength <= this._inputBufferLength;
            this._denoisedBufferLength += this._frameLength) {
            const frame = this._circularBuffer.subarray(
                this._denoisedBufferLength,
                this._denoisedBufferLength + this._frameLength
            );

            frame.set(dfProcessFrame(this._state, frame));
        }

        let unsentDenoisedDataLength;

        if (this._denoisedBufferIndx > this._denoisedBufferLength) {
            unsentDenoisedDataLength = this._circularBufferLength - this._denoisedBufferIndx;
        } else {
            unsentDenoisedDataLength = this._denoisedBufferLength - this._denoisedBufferIndx;
        }

        if (unsentDenoisedDataLength >= outData.length) {
            outData.set(this._circularBuffer.subarray(
                this._denoisedBufferIndx,
                this._denoisedBufferIndx + outData.length
            ), 0);
            this._denoisedBufferIndx += outData.length;
        }

        if (this._denoisedBufferIndx === this._circularBufferLength) {
            this._denoisedBufferIndx = 0;
        }

        if (this._inputBufferLength === this._circularBufferLength) {
            this._inputBufferLength = 0;
            this._denoisedBufferLength = 0;
        }

        if (this._overloadGuard) {
            this._checkOverload(startedAt);
        }

        return true;
    }

    /**
     * Accounts the time spent in the current {@code process()} call and switches to pass-through when
     * the device is consistently too slow for real-time processing.
     *
     * @param {number} startedAt - Date.now() at the start of the call.
     * @returns {void}
     */
    private _checkOverload(startedAt: number) {
        const now = Date.now();

        this._busyMs += now - startedAt;

        const elapsed = now - this._windowStart;

        if (elapsed < OVERLOAD_WINDOW_MS) {
            return;
        }

        this._overloadStrikes = this._busyMs / elapsed > this._overloadLoad ? this._overloadStrikes + 1 : 0;
        this._busyMs = 0;
        this._windowStart = now;

        if (this._overloadStrikes >= OVERLOAD_STRIKES) {
            this._bypass = true;
            this.port.postMessage({ type: 'overload' });
        }
    }
}

registerProcessor('DeepFilterWorklet', DeepFilterWorklet);
