/**
 * Imágenes del juego (edificios, unidades y emblemas).
 *
 * Los originales viven en `public/assets/game/{buildings,units,civilizations}/`
 * (1024px aprox., ~71 MB en total). La interfaz usa las miniaturas de
 * `public/assets/game/thumbs/` (máx. 512px, ~7 MB, generadas por scripts/makeGameThumbs.mjs) para no descargar
 * decenas de megas al abrir la Aldea o el Ejército.
 */

const thumb = (folder: string, file: string) => `/assets/game/thumbs/${folder}/${file}.webp`;

/** Edificios base: tipo interno -> imagen. */
export const BUILDING_IMAGES: Record<string, string> = {
  castillo: thumb('buildings', '0001_castillo'),
  viviendas: thumb('buildings', '0002_viviendas'),
  granja: thumb('buildings', '0003_granja'),
  aserradero: thumb('buildings', '0004_aserradero'),
  cantera: thumb('buildings', '0005_cantera'),
  minaHierro: thumb('buildings', '0006_mina_hierro'),
  minaOro: thumb('buildings', '0007_mina_oro'),
  cuartel: thumb('buildings', '0008_cuartel'),
  herreria: thumb('buildings', '0009_herreria'),
  universidad: thumb('buildings', '0010_universidad'),
  murallas: thumb('buildings', '0011_murallas'),
  mercado: thumb('buildings', '0012_mercado'),
  parlamento: thumb('buildings', '0013_parlamento'),
  hospitalMilitar: thumb('buildings', '0014_hospital_militar'),
  taberna: thumb('buildings', '0015_taberna'),
  panaderia: thumb('buildings', '0016_panaderia'),
  iglesia: thumb('buildings', '0017_iglesia'),
  circo: thumb('buildings', '0018_circo_feria'),
};

/**
 * Edificio único de cada civilización: sustituye a la imagen del edificio
 * base que representa (p. ej. el Campo de Tiro inglés es su Cuartel).
 * Debe coincidir con `uniqueBuilding` de CIVILIZATION_IDENTITIES.
 */
export const CIVILIZATION_BUILDING_IMAGES: Record<string, { buildingType: string; image: string }> = {
  ingleses: { buildingType: 'cuartel', image: thumb('buildings', '0019_edificio_ingleses_campo_de_tiro') },
  romanos: { buildingType: 'cuartel', image: thumb('buildings', '0020_edificio_romanos_castra') },
  griegos: { buildingType: 'universidad', image: thumb('buildings', '0021_edificio_griegos_liceo') },
  vikingos: { buildingType: 'taberna', image: thumb('buildings', '0022_edificio_vikingos_salon_largo') },
  bizantinos: { buildingType: 'circo', image: thumb('buildings', '0023_edificio_bizantinos_hipodromo') },
  arabes: { buildingType: 'mercado', image: thumb('buildings', '0024_edificio_arabes_caravasar') },
  mongoles: { buildingType: 'viviendas', image: thumb('buildings', '0025_edificio_mongoles_ger_del_kan') },
  chinos: { buildingType: 'granja', image: thumb('buildings', '0026_edificio_chinos_arrozal_imperial') },
  japoneses: { buildingType: 'herreria', image: thumb('buildings', '0027_edificio_japoneses_herreria_del_maestro_forjador') },
  navajos: { buildingType: 'taberna', image: thumb('buildings', '0028_edificio_navajos_hogar_de_rastreadores') },
  aztecas: { buildingType: 'iglesia', image: thumb('buildings', '0029_edificio_aztecas_templo_mayor') },
  masais: { buildingType: 'viviendas', image: thumb('buildings', '0030_edificio_masais_boma') },
};

/** Unidades por civilización y tipo de tropa. */
export const UNIT_IMAGES: Record<string, Record<string, string>> = {
  japoneses: {
    infanteria: thumb('units', '0201_samurai_infanteria'),
    arqueria: thumb('units', '0202_samurai_arqueria'),
    caballeria: thumb('units', '0203_japoneses_caballeria_samurai_a_caballo'),
    asedio: thumb('units', '0204_japoneses_asedio_ozutsu'),
  },
  ingleses: {
    infanteria: thumb('units', '0205_ingleses_infanteria_hombre_de_armas'),
    arqueria: thumb('units', '0206_ingleses_arqueria_arquero_de_arco_largo'),
    caballeria: thumb('units', '0207_ingleses_caballeria_caballero'),
    asedio: thumb('units', '0208_ingleses_asedio_trabuquete'),
  },
  romanos: {
    infanteria: thumb('units', '0209_romanos_infanteria_legionario'),
    arqueria: thumb('units', '0210_romanos_arqueria_sagittarius'),
    caballeria: thumb('units', '0211_romanos_caballeria_eques'),
    asedio: thumb('units', '0212_romanos_asedio_onagro'),
  },
  griegos: {
    infanteria: thumb('units', '0213_griegos_infanteria_hoplita'),
    arqueria: thumb('units', '0214_griegos_arqueria_peltasta'),
    caballeria: thumb('units', '0215_griegos_caballeria_hippeis'),
    asedio: thumb('units', '0216_griegos_asedio_oxybeles'),
  },
  vikingos: {
    infanteria: thumb('units', '0217_vikingos_infanteria_huscarl'),
    arqueria: thumb('units', '0218_vikingos_arqueria_arquero_del_fiordo'),
    caballeria: thumb('units', '0219_vikingos_caballeria_jinete_del_norte'),
    asedio: thumb('units', '0220_vikingos_asedio_ariete'),
  },
  bizantinos: {
    infanteria: thumb('units', '0221_bizantinos_infanteria_skutatos'),
    arqueria: thumb('units', '0222_bizantinos_arqueria_toxotes'),
    caballeria: thumb('units', '0223_bizantinos_caballeria_catafracto'),
    asedio: thumb('units', '0224_bizantinos_asedio_helepolis'),
  },
  arabes: {
    infanteria: thumb('units', '0225_arabes_infanteria_lancero_del_califato'),
    arqueria: thumb('units', '0226_arabes_arqueria_arquero_arabe'),
    caballeria: thumb('units', '0227_arabes_caballeria_jinete_ligero'),
    asedio: thumb('units', '0228_arabes_asedio_manjaniq'),
  },
  mongoles: {
    infanteria: thumb('units', '0229_mongoles_infanteria_guardia_de_la_horda'),
    arqueria: thumb('units', '0230_mongoles_arqueria_arquero_de_la_estepa'),
    caballeria: thumb('units', '0231_mongoles_caballeria_jinete_arquero'),
    asedio: thumb('units', '0232_mongoles_asedio_trabuquete_de_contrapeso'),
  },
  chinos: {
    infanteria: thumb('units', '0233_chinos_infanteria_lancero_song'),
    arqueria: thumb('units', '0234_chinos_arqueria_ballestero'),
    caballeria: thumb('units', '0235_chinos_caballeria_jinete_song'),
    asedio: thumb('units', '0236_chinos_asedio_catapulta_de_traccion'),
  },
  navajos: {
    infanteria: thumb('units', '0237_navajos_infanteria_rastreador_dine'),
    arqueria: thumb('units', '0238_navajos_arqueria_arquero_navajo'),
    caballeria: thumb('units', '0239_navajos_caballeria_jinete_explorador'),
    asedio: thumb('units', '0240_navajos_asedio_cuadrilla_de_asalto'),
  },
  aztecas: {
    infanteria: thumb('units', '0241_aztecas_infanteria_guerrero_aguila'),
    arqueria: thumb('units', '0242_aztecas_arqueria_atlatl_y_honderos'),
    caballeria: thumb('units', '0243_aztecas_caballeria_guerrero_jaguar_elite_a_pie'),
    asedio: thumb('units', '0244_aztecas_asedio_cuadrilla_de_asalto'),
  },
  masais: {
    infanteria: thumb('units', '0245_masais_infanteria_guerrero_moran'),
    arqueria: thumb('units', '0246_masais_arqueria_arquero_masai'),
    caballeria: thumb('units', '0247_masais_caballeria_jinete_de_la_sabana'),
    asedio: thumb('units', '0248_masais_asedio_ariete_ligero'),
  },
};

export const SPY_IMAGE = thumb('units', '0253_espia');

/** Máquinas de asedio concretas: id de tipo -> imagen (conceptos 0254-0263). */
export const SIEGE_IMAGES: Record<string, string> = {
  onagro_campana: thumb('units', '0254_onagro_campana'),
  carrobalista: thumb('units', '0255_carrobalista'),
  espringarda_movil: thumb('units', '0256_espringarda_movil'),
  trabuchet_traccion: thumb('units', '0257_trabuchet_traccion'),
  arcuballista: thumb('units', '0258_arcuballista'),
  fustibalo_campo: thumb('units', '0259_fustibalo_campo'),
  mangonel_tactico: thumb('units', '0260_mangonel_tactico'),
  carros_artillados: thumb('units', '0261_carros_artillados'),
  ariete_movil: thumb('units', '0262_ariete_movil'),
  torres_asalto: thumb('units', '0263_torres_asalto'),
};

/** [2026-12-14] Caravana de fundación: carrito con representante diplomático (concepto 0249). */
export const FOUNDATION_CARAVAN_IMAGE = thumb('units', '0249_caravana_fundacion');

export function foundationCaravanImage(): string {
  return FOUNDATION_CARAVAN_IMAGE;
}

/** Mercenarios de la Taberna: id de tipo -> imagen. */
export const MERCENARY_IMAGES: Record<string, string> = {
  mesnada_sueldo: thumb('units', '0264_merc_mesnada_sueldo'),
  lanceros_sueldo: thumb('units', '0265_merc_lanceros_sueldo'),
  arqueros_fortuna: thumb('units', '0266_merc_arqueros_fortuna'),
  jinetes_fortuna: thumb('units', '0267_merc_jinetes_fortuna'),
  compania_veterana: thumb('units', '0268_merc_compania_veterana'),
  guardia_mercenaria: thumb('units', '0269_merc_guardia_mercenaria'),
};

/** Emblemas de civilización. */
export const CIVILIZATION_EMBLEMS: Record<string, string> = {
  ingleses: thumb('civilizations', '0101_emblema_ingleses'),
  romanos: thumb('civilizations', '0102_emblema_romanos'),
  griegos: thumb('civilizations', '0103_emblema_griegos'),
  vikingos: thumb('civilizations', '0104_emblema_vikingos'),
  bizantinos: thumb('civilizations', '0105_emblema_bizantinos'),
  arabes: thumb('civilizations', '0106_emblema_arabes'),
  mongoles: thumb('civilizations', '0107_emblema_mongoles'),
  chinos: thumb('civilizations', '0108_emblema_chinos'),
  japoneses: thumb('civilizations', '0109_emblema_japoneses'),
  navajos: thumb('civilizations', '0110_emblema_navajos'),
  aztecas: thumb('civilizations', '0111_emblema_aztecas'),
  masais: thumb('civilizations', '0112_emblema_masais'),
};

/** Identificadores antiguos guardados en reinos viejos. */
const LEGACY_CIVILIZATIONS: Record<string, string> = {
  indiosAmericanos: 'navajos',
  indios_americanos: 'navajos',
  keniatas: 'masais',
  vikingo: 'vikingos',
  navajo: 'navajos',
};

export function normalizeCivilization(civilization: string | null | undefined): string | null {
  if (!civilization) return null;
  return LEGACY_CIVILIZATIONS[civilization] ?? civilization;
}

/** Imagen de un edificio, con la variante única de la civilización si aplica. */
export function buildingImage(
  buildingType: string | null | undefined,
  civilization?: string | null,
): string | null {
  if (!buildingType) return null;
  const civ = normalizeCivilization(civilization);
  const unique = civ ? CIVILIZATION_BUILDING_IMAGES[civ] : undefined;
  if (unique && unique.buildingType === buildingType) return unique.image;
  return BUILDING_IMAGES[buildingType] ?? null;
}

/** Imagen de una unidad según civilización y tipo de tropa. */
export function unitImage(
  unitType: string | null | undefined,
  civilization?: string | null,
  options?: { isMercenary?: boolean; mercenaryTypeId?: string | null },
): string | null {
  if (!unitType) return null;
  if (unitType === 'espia') return SPY_IMAGE;
  if (SIEGE_IMAGES[unitType]) return SIEGE_IMAGES[unitType];
  if (unitType === 'caravana_fundacion') return FOUNDATION_CARAVAN_IMAGE;
  if (options?.isMercenary && options.mercenaryTypeId) {
    return MERCENARY_IMAGES[options.mercenaryTypeId] ?? null;
  }
  const civ = normalizeCivilization(civilization);
  const byCiv = civ ? UNIT_IMAGES[civ]?.[unitType] : undefined;
  // Sin civilización conocida se usa el juego romano como genérico.
  return byCiv ?? UNIT_IMAGES.romanos[unitType] ?? null;
}

export function mercenaryImage(mercenaryTypeId: string | null | undefined): string | null {
  if (!mercenaryTypeId) return null;
  return MERCENARY_IMAGES[mercenaryTypeId] ?? null;
}

export function civilizationEmblem(civilization: string | null | undefined): string | null {
  const civ = normalizeCivilization(civilization);
  return civ ? CIVILIZATION_EMBLEMS[civ] ?? null : null;
}
