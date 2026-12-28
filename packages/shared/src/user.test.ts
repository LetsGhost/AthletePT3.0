import { describe, expect, it } from "vitest";

import { personNameSchema } from "./user";

describe("personNameSchema", () => {
  it("lässt normale Namen zu", () => {
    for (const name of ["Max Muster", "José María", "Anna-Lena O'Brien", "Jr. Smith"]) {
      expect(personNameSchema.safeParse(name).success).toBe(true);
    }
  });

  it("lehnt Namen mit Link oder Domain ab (Phishing in offiziellen Mails)", () => {
    for (const name of [
      "http://boese.example",
      "Gewinn unter www.boese.example",
      "klick boese.net jetzt",
      "mail@boese.com",
    ]) {
      expect(personNameSchema.safeParse(name).success).toBe(false);
    }
  });
});
