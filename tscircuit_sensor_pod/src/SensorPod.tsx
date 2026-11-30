import React from "react";
import { PowerSubsystem } from "./PowerSubsystem";
import { ZoneASubsystem } from "./ZoneASubsystem";
import { ZoneBSubsystem } from "./ZoneBSubsystem";
import { NETS } from "./types";

/**
 * Active-Interlock Cold-Chain Sensor Pod
 * Complete tscircuit Board Definition
 *
 * Mechanical Specs:
 * - 85.0 mm x 50.0 mm credit-card footprint, 1.6 mm thickness
 * - 3.0 mm corner fillets
 * - 4x M2.5 non-plated mounting holes inset 4 mm from corners
 * - Dual-Zone IP67 physical isolation (Zone A Sealed Core vs Zone B Gas Chamber)
 * - 2.5 mm silicone gasket compression rib at X = +16.5 mm
 * - 1.5 mm milled thermal isolation slot around SGP40 with 2.0 mm solid neck
 */
export const SensorPod: React.FC = () => {
  return (
    <board
      width="85mm"
      height="50mm"
      center={[0, 0]}
      cornerFillet="3mm"
    >
      {/* =====================================================================
          1. Explicit System Net Declarations
          ===================================================================== */}
      <net name="GND" />
      <net name="V3_3" />
      <net name="VBAT" />
      <net name="I2C_SDA" />
      <net name="I2C_SCL" />
      <net name="SPI_SCK" />
      <net name="SPI_MOSI" />
      <net name="SPI_MISO" />
      <net name="FLASH_CS" />
      <net name="ACCEL_INT1" />
      <net name="TAMPER_NMI" />
      <net name="LATCH_DET" />
      <net name="VCAP_BUFFER" />
      <net name="SW_NODE" />

      {/* =====================================================================
          2. Mechanical Mounting Holes (4x M2.5, inset 4mm from board corners)
             Board bounds: X: [-42.5, +42.5], Y: [-25.0, +25.0]
             Hole centers: (+/- 38.5mm, +/- 21.0mm)
          ===================================================================== */}
      {/* Top-Left Mounting Hole */}
      <hole pcbX="-38.5mm" pcbY="21mm" diameter="2.5mm" />

      {/* Top-Right Mounting Hole */}
      <hole pcbX="38.5mm" pcbY="21mm" diameter="2.5mm" />

      {/* Bottom-Left Mounting Hole */}
      <hole pcbX="-38.5mm" pcbY="-21mm" diameter="2.5mm" />

      {/* Bottom-Right Mounting Hole */}
      <hole pcbX="38.5mm" pcbY="-21mm" diameter="2.5mm" />

      {/* 5.0mm keepout rings around mounting holes (silkscreen reference) */}
      <silkscreencircle pcbX="-38.5mm" pcbY="21mm" radius="2.5mm" />
      <silkscreencircle pcbX="38.5mm" pcbY="21mm" radius="2.5mm" />
      <silkscreencircle pcbX="-38.5mm" pcbY="-21mm" radius="2.5mm" />
      <silkscreencircle pcbX="38.5mm" pcbY="-21mm" radius="2.5mm" />

      {/* =====================================================================
          3. IP67 Silicone Gasket Compression Rib & Dual-Zone Separation
             Gasket rib presses along X = +16.5mm (from Y = -23mm to +23mm).
             Zero top-layer copper traces or vias permitted under this rib.
          ===================================================================== */}
      <silkscreenline
        x1="16.5mm"
        y1="-23mm"
        x2="16.5mm"
        y2="23mm"
        strokeWidth="2.5mm"
      />
      <silkscreentext pcbX="16.5mm" pcbY="0mm" fontSize="0.7mm">
        IP67 GASKET SEAL RIB (2.5mm KEEPOUT)
      </silkscreentext>

      {/* Zone Identification Silkscreen Labels */}
      <silkscreentext pcbX="-15mm" pcbY="-22mm" fontSize="0.9mm">
        ZONE A: HERMETIC CORE (MCU / PMIC / SENSORS)
      </silkscreentext>
      <silkscreentext pcbX="30mm" pcbY="-22mm" fontSize="0.8mm">
        ZONE B: GAS SNIFFER
      </silkscreentext>

      {/* =====================================================================
          4. RF Antenna Keepout Zone (ESP32-S3 PCB Meander Antenna)
             Oriented towards top edge with 15mm clearance
          ===================================================================== */}
      <silkscreenrect
        pcbX="-2mm"
        pcbY="20mm"
        width="18mm"
        height="8mm"
      />
      <silkscreentext pcbX="-2mm" pcbY="20mm" fontSize="0.7mm">
        RF ANTENNA KEEP-OUT ZONE
      </silkscreentext>

      {/* Board Title Silkscreen */}
      <silkscreentext pcbX="-12mm" pcbY="22mm" fontSize="0.9mm">
        ACTIVE-INTERLOCK SENSOR POD v2.0
      </silkscreentext>

      {/* =====================================================================
          5. Subsystem Component Modules
          ===================================================================== */}
      {/* Power Tree: TPS62840 Buck PMIC, Battery J1, Supercapacitor Buffer */}
      <PowerSubsystem />

      {/* Zone A: ESP32-S3 MCU, W25Q32 Flash, ADXL345, MLX90614, Cradle J2 */}
      <ZoneASubsystem />

      {/* Zone B: SGP40 Gas Sensor, SHT31 Temp/RH, 1.5mm Thermal Isolation Cutout */}
      <ZoneBSubsystem />
    </board>
  );
};

export default SensorPod;
