/** Messages between the main thread and the M0 probe worker. */
export type ProbeRequest = { type: "probe" };
export type ProbeResponse = {
  type: "probe-result";
  webgl2: boolean;
  clearReadback: number[] | null;
  shaderReadback: number[] | null;
  error: string | null;
};
