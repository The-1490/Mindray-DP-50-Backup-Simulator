/**
 * Bundled 10 real Mindray sample files from the shared Google Drive folder (26 bytes each).
 * Allows Project CIN/FRM Viewer to run fully client-side on GitHub Pages without a Node server.
 */
export interface BundledSampleRecord {
  filename: string;
  rawContent: string;
}

export const BUNDLED_DRIVE_SAMPLES: BundledSampleRecord[] = [
  { filename: '202612191037150001SMP.FRM', rawContent: '1\r\n202612191037150001SMP\r\n' },
  { filename: '202612191037160002SMP.CIN', rawContent: '2\r\n202612191037160002SMP\r\n' },
  { filename: '202612191046010004SMP.CIN', rawContent: '2\r\n202612191046010004SMP\r\n' },
  { filename: '202612191047060006SMP.FRM', rawContent: '1\r\n202612191047060006SMP\r\n' },
  { filename: '202612191047140007SMP.CIN', rawContent: '2\r\n202612191047140007SMP\r\n' },
  { filename: '202612191047460008SMP.CIN', rawContent: '2\r\n202612191047460008SMP\r\n' },
  { filename: '202612191048000009SMP.CIN', rawContent: '2\r\n202612191048000009SMP\r\n' },
  { filename: '202612191049210010SMP.CIN', rawContent: '2\r\n202612191049210010SMP\r\n' },
  { filename: '202612191054450013SMP.CIN', rawContent: '2\r\n202612191054450013SMP\r\n' },
  { filename: '202612191114230002ABD.FRM', rawContent: '1\r\n202612191114230002ABD\r\n' },
];
