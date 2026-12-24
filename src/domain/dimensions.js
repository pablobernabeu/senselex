// The rating protocol follows the Lancaster Sensorimotor Norms (Lynott, Connell,
// Brysbaert, Brand and Carney, 2020): six perceptual channels and five action
// effectors, each rated from 0 to 5. The validators, the norm calculations, the
// repository and the validation scripts read the channels from here. The
// database schema, the Atlas's rating form (src/web/app.js), the browser edition
// and the jsPsych plugin list them again, so a change here must be made there
// too.

export const PERCEPTUAL_DIMENSIONS = Object.freeze([
  'touch',
  'hearing',
  'smell',
  'taste',
  'vision',
  'interoception',
]);

export const ACTION_DIMENSIONS = Object.freeze([
  'mouth_throat',
  'hand_arm',
  'foot_leg',
  'head',
  'torso',
]);

export const ALL_DIMENSIONS = Object.freeze([
  ...PERCEPTUAL_DIMENSIONS,
  ...ACTION_DIMENSIONS,
]);

export const RATING_MIN = 0;
export const RATING_MAX = 5;

// The largest number of records one synchronisation request may carry. A full
// batch of this size serialises to roughly 340 KB, comfortably inside the
// default 1 MB body cap, and commits as a single transaction. Both the server
// validator and the offline client read this constant. A batch of long names can
// still exceed the body cap, and the client then halves it.
export const MAX_SYNC_BATCH = 1000;

// Elicitation responses are coded in the tradition Majid et al. (2018,
// https://doi.org/10.1073/pnas.1720419115) use, so that codability can be
// quantified rather than only described.
export const RESPONSE_TYPES = Object.freeze(['abstract', 'source_based', 'evaluative']);
