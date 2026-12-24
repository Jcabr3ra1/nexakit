// Reconoce por el texto un encargo de varias piezas, para que Claude valore llevarlo con el director sin que la persona
// tenga que escribir /director. Sin llamar a ningún modelo. Prefiere callar: el aviso solo sale con señales claras, y
// quien decide es Claude tras mirar el código. Reglas contrastadas con mensajes reales de uso.

const ORIGEN_AJENO = new Set([
  'task-notification', 'scheduled-trigger', 'peer', 'peer-send-message', 'projects-relay', 'channel', 'coordinator',
  'observer', 'observer-activity', 'auto-continuation', 'plugin', 'sdk',
]);
export const esDeLaPersona = (e) => !e.isMeta && !e.command && !ORIGEN_AJENO.has(e.origin?.kind);

// Lo pegado (si viene marcado), los bloques de código, las citas largas y las notas que otros mods de nexakit añadían al final del mensaje.
const PEGADO = /\n\n\[nexakit: [\s\S]*$|<(pasted_content|system-reminder|task-notification|agent-message|teammate-message)\b[\s\S]*?<\/\1[^<>]*>|```[\s\S]*?(?:```|$)|["“«][^"”»]{40,}["”»]/gu;
const CONSTRUIR = /(?<![\p{L}])(?:implement[aeo]\p{L}*|a[ñn]ad[aei]\p{L}*|agreg[aeou]\p{L}*|cre(?:a|ar|ame|es|emos)|constru[iy]\p{L}*|desarroll[ae]\p{L}*|program[ae](?:r|me|mos)?|haz(?:me|lo)?|hag[ao]\p{L}*|hacer|integr[ae](?:r|me|mos|lo)?|conect[ae](?:r|me|mos)?|redise[ñn][ae]\p{L}*|migr[ae](?:r|mos)?)(?![\p{L}])/giu;
// Cosas que casi siempre son varias piezas.
const GRANDE = /(?<![\p{L}])(?:m[oó]dulo|sistema|aplicaci[oó]n|app|plataforma|panel|dashboard|p[aá]gina web|tienda|crud|api|backend|integraci[oó]n|funcionalidad(?:es)?|flujo|secci[oó]n|pantallas)(?![\p{L}])/iu;
const ENTERO = /(?:hazlo todo|haz todo|enc[aá]rgate de todo|de principio a fin|de punta a punta|toda la (?:app|aplicaci[oó]n|funci[oó]n|parte))/iu;
const EXCLUYE = /(?:\bdirector\b|sin (?:subagentes|encargos|repartir)|no (?:uses|lances|mandes|encargues)|solo (?:dime|explica|quiero saber|mira|revisa|analiza)|no (?:toques|cambies|programes|hagas) nada)/iu;
const PUNTO_DE_LISTA = /^\s*(?:[-*•]|\d{1,2}[.)-])\s+\S/gmu;
const MIN = 60, MAX = 6000;

export function pareceTareaGrande(texto) {
  const limpio = String(texto ?? '').replace(PEGADO, ' ').trim();
  if (limpio.length < MIN || limpio.length > MAX || limpio.startsWith('/') || EXCLUYE.test(limpio)) return false;
  // Quien pregunta quiere una respuesta, aunque hable de construir.
  if (/¿|\?(?=\s|$)|^(?:c[oó]mo|qu[eé]|cu[aá]l|por qu[eé])(?!\p{L})/iu.test(limpio)) return false;
  const verbos = new Set((limpio.match(CONSTRUIR) ?? []).map((v) => v.toLowerCase().slice(0, 4)));
  if (verbos.size === 0) return false;
  if ((limpio.match(PUNTO_DE_LISTA) ?? []).length >= 3) return true;
  if (ENTERO.test(limpio)) return true;
  // Algo grande con varias partes enumeradas, o varias cosas distintas que construir.
  const partes = (limpio.match(/,|;|\by\b|\be\b|\btambi[eé]n\b|\badem[aá]s\b/giu) ?? []).length;
  return (GRANDE.test(limpio) && partes >= 3) || (verbos.size >= 3 && partes >= 3);
}

export const NOTA_DIRECTOR = '[nexakit: este encargo parece tener varias piezas. Si al mirar el proyecto lo confirmas, llévalo con la skill director sin esperar a que la persona te lo pida; si es una sola pieza, hazlo directamente. No la uses si las instrucciones, la memoria o las lecciones de este proyecto excluyen repartir trabajo entre IA.]';
