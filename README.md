# Byvandring VR · Arendal

Et spillbart 3D-nettleserspill og WebXR-opplevelse for **Meta Quest 2** og vanlig nettleser (desktop og mobil), bygget rundt **Pollen i Arendal (58.4605° N, 8.7697° E)** med en sammenhengende **3 000 meters radius** (6 km i diameter).

## Moduser
- **Start i VR**: Førsteperson i Meta Quest Browser via WebXR (`immersive-vr`) over HTTPS — uten installasjon eller sideloading.
- **Spill i nettleseren**: Tredjeperson med synlig, animert spillerfigur. Støtter tastatur/mus og berøringskontroller på mobil. Valgfri utsiktsmodus (`V`).

## Kontroller

### Meta Quest 2 (WebXR)
- **Venstre spak**: Gå i blikkretningen
- **Høyre spak**: 30° knekkvending (standard; kan endres til 45° eller myk i innstillinger)
- **Trigger**: Parabolsk teleportering til gyldig underlag (avviser vegger, tak, bratte skråninger og sjø) eller valg av landemerke / 3D-meny
- **B-knapp** (og X som reserve): Åpner 3D-meny i verden med **Fortsett**, **Kart**, **Innstillinger** (inkludert komfortvignett) og **Tilbake til Pollen**

### Nettleser (Desktop & Mobil)
- **WASD / Piltaster**: Gå
- **Shift**: Løp
- **Mus-dra + scroll**: Kameraorbit og zoom (kameraet trekker seg automatisk inn dersom en bygning kommer i mellom)
- **E / klikk på merke**: Åpne norsk stedskort
- **V**: Veksle valgfri utsiktsmodus
- **Mobil**: Venstre tommelstikke + høyre kamerasveip + Løp/Info-knapper

## Datapakker & API-er
Hele 3 km-radiusen rundt Pollen er forhåndsbehandlet i lokale, versjonerte sektorpakker (`public/data/arendal-v1/`) med:
- **Kartverket DTM** (`hoydedata.no`) — kontinuerlig 3D-terreng (505×505 globalt + 2 m kjerne i Pollen/Tyholmen/Torvet)
- **Kartverket DOM** (`hoydedata.no`) — målte bygnings- og takhøyder
- **OpenStreetMap via Overpass API** — bygningsomriss, veier, broer, brygger, parker og severdigheter
- **Kartverket WMTS Topografisk gråtone** — bakgrunnskart med lokal forhåndslagret kartfil for offline-bruk

Valgfrie sanntids- og tilleggskilder (blokkerer aldri oppstart):
- **Entur Vehicle Positions GraphQL** — valgfritt sanntidslag for faktiske busser og passasjerferger (tydelig adskilt fra simulert byliv)
- **MET Norway Locationforecast 2.0** — lokalt vær i Arendal
- **Kartverket Tide API** — varslet vannstand
- **Wikipedia REST API & Wikimedia Commons** — norske beskrivelser og geotaggede bilder med fotograf og lisens
- **GBIF / Artsobservasjoner** — lokale naturobservasjoner
- **Geonorge Adresse-API** — lokal gatereferanse innenfor 3 km-området

## Kjøre lokalt
```bash
npm install
npm run dev          # HTTP utviklingsserver
HTTPS=1 npm run dev  # HTTPS utviklingsserver (for lokal Quest-testing)
npm run build        # Produksjonsbygg til dist/
```
