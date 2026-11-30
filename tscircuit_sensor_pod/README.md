# Active-Interlock Cold-Chain Sensor Pod (tscircuit TSX)

Production-ready, ultra-low-power, dual-zone IP67 IoT telemetry sensor node designed using **tscircuit** (React / TSX).

---

## 1. Mechanical & Physical Architecture
- **Form Factor:** 85.0 mm × 50.0 mm (Credit-Card Standard), 1.6 mm FR4 thickness.
- **Corner Fillets:** 3.0 mm radius rounded corners on all four edges.
- **Mounting Holes:** 4× M2.5 non-plated mounting holes inset by 4.0 mm from the board perimeter at `(±38.5 mm, ±21.0 mm)` with 5.0 mm circular keepout zones.
- **Surface Finish:** Electroless Nickel Immersion Gold (ENIG) for anti-corrosion in condensing cold rooms (-20 °C to +50 °C).

---

## 2. Ingress Protection (IP67) Dual-Zone Isolation
The PCB is mechanically partitioned into two distinct hermetic chambers:
1. **Zone A (Hermetically Sealed Core: X = -42.5 mm to +15.0 mm):**
   - Houses the host MCU (ESP32-S3-WROOM-1-N8), 60 nA Iq buck PMIC (TPS62840), primary LiSOCl2 battery interface, 0.5 F supercapacitor pulse buffer, SPI NOR flash, accelerometer, and cradle tamper wiping pads.
2. **Zone B (Atmospheric Gas Sniffer Chamber: X = +18.0 mm to +42.5 mm):**
   - Directly faces enclosure venting slots shielded by an external hydrophobic/oleophobic ePTFE membrane (0.2 µm pore size, IP67 waterproof).
   - Houses the Sensirion SGP40 VOC / Spoilage sensor and Sensirion SHT31-DIS-B high-precision ambient temp/RH sensor.
3. **Silicone Gasket Rib Keepout (X = +16.5 mm):**
   - A 2.5 mm wide compression line where an elastomer gasket rib compresses directly against bare FR4. No vias or top copper traces cross this barrier.
4. **1.5 mm Milled Thermal Isolation Cutout Slot:**
   - Dual 1.5 mm routed air-gap cutout slots severing the FR4 substrate between the SGP40 hotplate footprint and the SHT31 sensor cluster.
   - Preserves a narrow 2.0 mm solid FR4 routing neck (`X: 29.0 mm to 31.0 mm`), cutting thermal conductivity to < 0.05 W/m·K and eliminating hotplate (350 °C) thermal bleed error into ambient temperature readings.

---

## 3. Bill of Materials (BOM) & Component Mapping
| RefDes | Component | Package / Footprint | Description / Role |
| :--- | :--- | :--- | :--- |
| **U1** | TI TPS62840DLYR | SON-6 (1.5×2.0 mm) | 60 nA Iq ultra-low-power buck converter (3.6 V to 3.3 V) |
| **U2** | Espressif ESP32-S3-WROOM-1-N8 | QFN-40 Module | Dual-Core LX7 MCU, 8 MB Flash, top-edge PCB antenna |
| **U3** | Sensirion SGP40-DIS | DFN-6 (2.44×2.44 mm) | Gas & Spoilage MOX sensor (I2C: 0x59) in Zone B |
| **U4** | Sensirion SHT31-DIS-B | DFN-8 (2.5×2.5 mm) | High-precision Temp & RH sensor (I2C: 0x44) in Zone B |
| **U5** | Melexis MLX90614ESF-DCC | TO-39-4 (Circular Can) | 35° narrow FOV non-contact infrared pyrometer (I2C: 0x5A) |
| **U6** | Analog Devices ADXL345BCCZ | LGA-14 (3×5 mm) | 3-axis ultra-low-power accelerometer (I2C: 0x53) |
| **U7** | Winbond W25Q32JVSSIQ | SOIC-8 (3.9×4.9 mm) | 32 Mb SPI NOR Flash for tamper & telemetry audit trails |
| **J1** | Keystone / JST-PH 2.0 mm | SMT / TH 2-Pin | Polarized 3.6 V primary LiSOCl2 battery connector |
| **J2** | SMD Gold Pogo Pad Header | 4-Pin 2.54 mm Array | External cradle dock & anti-theft continuity tamper loop |
| **C_SUPER**| Eaton HV0810-2R7105-R | Radial EDLC D8.0 mm | 0.5 F 3.3 V pulse supercapacitor buffer |
| **L1** | LPS3015 / Murata 2.2 µH | 0805 Shielded | Buck switching inductor for TPS62840 |
| **R_SDA, R_SCL** | Thin-Film 4.7 kΩ | 0603 | Shared 3.3 V I2C pull-up resistors |
| **C1–C8** | Murata 100 nF X7R | 0402 Ceramic | Dedicated local high-frequency decoupling per IC |

---

## 4. Running & Exporting with tscircuit
```bash
# Install dependencies
npm install

# Live interactive 3D and 2D PCB preview
npm run dev

# Export to KiCad PCB / Schematic
npm run export:kicad

# Export to Gerber files (RS-274X) for PCB manufacturing
npm run export:gerber
```
