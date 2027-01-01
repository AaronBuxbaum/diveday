import { Map as LeafletMap } from "leaflet";

// jsdom parses CSS transitions and never ends one, so an animated Leaflet change never lands.
LeafletMap.mergeOptions({ fadeAnimation: false, markerZoomAnimation: false, zoomAnimation: false });
