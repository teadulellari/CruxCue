export interface ProductInfo {
  readonly name: "CruxCue";
  readonly version: string;
  readonly tagline: string;
}

export const PRODUCT_INFO: ProductInfo = Object.freeze({
  name: "CruxCue",
  version: "0.4.23",
  tagline: "Don't ship code you cannot explain.",
});
