// S143: the runtime's own machine ids. poly-runtime hosts PT9.7's OutboxIntent at each retry bound m from 1 to 10
// as runtime<m>.OutboxIntent (runtime.OutboxIntent at 3), so a program machine in a module named runtime or
// runtime<m> is refused by the checker under PL1208, whatever bounds a build declares or intents a store holds.
// The one module the checker takes under those names is PT9.7's model at a bound, identified by its module digest
// (digest(module), PT15). test/reserved-runtime.test.mjs recomputes these from the model's text, so a change to
// PT9.7 that is not pinned here fails there, never silently.

export const RESERVED_MODULE = /^runtime\d*$/;

export const RUNTIME_MODEL_DIGESTS: ReadonlySet<string> = new Set([
  'sha256:1729112e73c65318dd132c0ed8491e002524417fc014c9555ca3e9ced8da98da',
  'sha256:afd629c44863be4e897121ce292a07c4fea91748d72fa1a39195e02d7fc477d4',
  'sha256:611f975bbc946a38df328808ee477438f0de388a0047c349b679b3efcb760733',
  'sha256:26ef3c5ba29b847f9d0be63df0b08212e090f10a33a19170e60457b2735534f7',
  'sha256:161128ffa4ce1d2adfbfaf89dcadbd0c1da446dda2ee5528c8a43d283513f325',
  'sha256:10c52afc8e0643dd9c6e51e40622865a138b99d31cc4b38c42ef64214ac7974e',
  'sha256:36d9948a0bd538a16859300fc28e7b10419e15ce37ff49078639060852d95227',
  'sha256:11cfa533680afd961fb1aee5273eb18ffe48f7666de56d1c1f75fa5f04ac6986',
  'sha256:320af73971f061dc07289be881478a69ac8213b7e734bba37d0972857aec76fe',
  'sha256:b68b6b44fda53bb2a5d5d12d708aff8db868444ec5dfce0932be08ee19edc0bb',
]);
