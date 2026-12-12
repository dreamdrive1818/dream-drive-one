import { classifyZohoKycKind, kycKindLabel, normalizeKind } from "../../../lib/kyc";

describe("kycKindLabel", () => {
  it("uses ID card wording instead of Aadhaar", () => {
    expect(kycKindLabel("AADHAAR")).toBe("ID card");
    expect(kycKindLabel("AADHAAR_FRONT")).toBe("ID card front");
    expect(kycKindLabel("AADHAAR_BACK")).toBe("ID card back");
    expect(kycKindLabel("DL")).toBe("Driving licence");
  });
});

describe("classifyZohoKycKind", () => {
  it("maps Zoho aadhar front/back fields to distinct ID kinds", () => {
    expect(classifyZohoKycKind("aadhar_front_image")).toBe("AADHAAR_FRONT");
    expect(classifyZohoKycKind("aadhar_back_image")).toBe("AADHAAR_BACK");
    expect(classifyZohoKycKind("Adhaar Back")).toBe("AADHAAR_BACK");
    expect(classifyZohoKycKind("Adhar Front")).toBe("AADHAAR_FRONT");
  });

  it("maps DL fields to DL and does not confuse with ID back", () => {
    expect(classifyZohoKycKind("dl_image")).toBe("DL");
    expect(classifyZohoKycKind("Driving Licence")).toBe("DL");
    expect(classifyZohoKycKind("Upload DL")).toBe("DL");
  });

  it("maps selfie and pan", () => {
    expect(classifyZohoKycKind("driver_selfie")).toBe("SELFIE");
    expect(classifyZohoKycKind("pan_image")).toBe("PAN");
  });
});

describe("normalizeKind aliases", () => {
  it("accepts ID_FRONT / ID_BACK aliases", () => {
    expect(normalizeKind("ID_FRONT")).toBe("AADHAAR_FRONT");
    expect(normalizeKind("ID_BACK")).toBe("AADHAAR_BACK");
  });
});
