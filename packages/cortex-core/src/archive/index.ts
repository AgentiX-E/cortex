/** Opt-in fixed-slot recurrent archive (RecMem-style compression building block). */
export { RecurrentArchive, type RecurrentArchiveOptions } from './slots.js';
export {
  kullbackLeibler,
  softmaxDistribution,
  streamConsistency,
  type StreamConsistencyOptions,
  type StreamConsistencyReading,
} from './consistency.js';
