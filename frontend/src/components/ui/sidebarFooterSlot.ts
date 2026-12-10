/**
 * Ranura del pie de la barra lateral para la pestaña «Plan». App guarda el elemento `div.sidebar-footer-plan` y lo
 * provee con este contexto; quien quiera dibujar en ese pie lo hace con un portal. `null` = sin ranura (el
 * contenido se queda en línea).
 */

import { createContext } from "react";

export const SidebarFooterSlotContext = createContext<HTMLElement | null>(null);
