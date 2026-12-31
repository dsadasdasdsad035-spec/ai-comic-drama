export declare const COSTUME_CATEGORIES: Array<{ id: string; label: string; defaultScope: string }>
export declare const COSTUME_STYLES: string[]
export declare const COSTUME_FORMATS: Array<{ id: string; label: string; prompt: string }>
export declare const TRYON_SCOPES: Record<string, { id: string; label: string; prompt: string }>
export declare const TRYON_POSE_MODES: Record<string, { id: string; label: string; prompt: string }>
export declare function registerCostumeAssetRoutes(
  app: any,
  deps?: Record<string, any>,
): (req: any, res: any, urlOverride?: string) => Promise<boolean>
