import React from "react";
import { NETS } from "./types";

/**
 * ZoneBSubsystem (Atmospheric Gas Sniffer Chamber: X from +18.0mm to +42.5mm)
 * - U3: Sensirion SGP40-DIS Gas / VOC Sensor (DFN-6, 2.44x2.44mm)
 * - U4: Sensirion SHT31-DIS-B High-Precision Temp/RH Sensor (DFN-8, 2.5x2.5mm)
 * - 1.5mm Milled Thermal Isolation Cutout Slot:
 *     Severs the substrate between SGP40's 350 degC micro-hotplate and SHT31,
 *     leaving a precise 2.0mm solid FR4 routing neck for power & I2C lines.
 * - Decoupling: Dedicated 100nF 0402 ceramic capacitors for both sensors
 */
export const ZoneBSubsystem: React.FC = () => {
  return (
    <>
      {/* =========================================================================
          1.5mm Milled Thermal Isolation Air-Gap Cutouts
          Slots sever FR4 thermal conductivity (< 0.05 W/m-K) between SGP40 and SHT31
          Leaving a 2.0mm solid neck (X: 29.0mm to 31.0mm) for trace routing
          ========================================================================= */}
      {/* Left Slot of Thermal Barrier (X: 20.0mm to 29.0mm, width=9mm, height=1.5mm) */}
      <cutout
        shape="rect"
        width="9mm"
        height="1.5mm"
        pcbX="24.5mm"
        pcbY="0mm"
      />

      {/* Right Slot of Thermal Barrier (X: 31.0mm to 40.0mm, width=9mm, height=1.5mm) */}
      <cutout
        shape="rect"
        width="9mm"
        height="1.5mm"
        pcbX="35.5mm"
        pcbY="0mm"
      />

      {/* Silkscreen labeling for Thermal Barrier & Trace Neck */}
      <silkscreentext pcbX="25mm" pcbY="2mm" fontSize="0.7mm">
        1.5mm THERMAL SLOT
      </silkscreentext>
      <silkscreentext pcbX="30mm" pcbY="-2mm" fontSize="0.6mm">
        2.0mm BRIDGE
      </silkscreentext>

      {/* =========================================================================
          U3: Sensirion SGP40-DIS Gas / VOC Sensor (DFN-6, 2.44x2.44mm)
          Positioned on the thermally isolated hotplate island (pcbY = +10mm)
          ========================================================================= */}
      <chip
        name="U3"
        footprint="dfn6"
        pcbX="33mm"
        pcbY="10mm"
        pinLabels={{
          pin1: "VDD",
          pin2: "VSS_1",
          pin3: "SDA",
          pin4: "VDDH",
          pin5: "VSS_2",
          pin6: "SCL",
        }}
      />
      <trace from=".U3 > .VDD" to={NETS.V3_3} />
      <trace from=".U3 > .VSS_1" to={NETS.GND} />
      <trace from=".U3 > .SDA" to={NETS.I2C_SDA} />
      <trace from=".U3 > .VDDH" to={NETS.V3_3} />
      <trace from=".U3 > .VSS_2" to={NETS.GND} />
      <trace from=".U3 > .SCL" to={NETS.I2C_SCL} />

      {/* SGP40 Decoupling Capacitor (100nF 0402) */}
      <capacitor
        name="C_U3"
        capacitance="100nF"
        footprint="0402"
        pcbX="33mm"
        pcbY="15mm"
      />
      <trace from=".C_U3 > .pos" to={NETS.V3_3} />
      <trace from=".C_U3 > .neg" to={NETS.GND} />

      {/* =========================================================================
          U4: Sensirion SHT31-DIS-B Temp & RH Sensor (DFN-8, 2.5x2.5mm)
          Positioned on the ambient sniffer side (pcbY = -10mm)
          ========================================================================= */}
      <chip
        name="U4"
        footprint="dfn8"
        pcbX="33mm"
        pcbY="-10mm"
        pinLabels={{
          pin1: "SDA",
          pin2: "ADDR",
          pin3: "ALERT",
          pin4: "SCL",
          pin5: "VDD",
          pin6: "nRESET",
          pin7: "R",
          pin8: "VSS",
          pin9: "EP_GND",
        }}
      />
      <trace from=".U4 > .SDA" to={NETS.I2C_SDA} />
      <trace from=".U4 > .ADDR" to={NETS.GND} />       {/* 0x44 I2C address */}
      <trace from=".U4 > .SCL" to={NETS.I2C_SCL} />
      <trace from=".U4 > .VDD" to={NETS.V3_3} />
      <trace from=".U4 > .nRESET" to={NETS.V3_3} />
      <trace from=".U4 > .R" to={NETS.GND} />
      <trace from=".U4 > .VSS" to={NETS.GND} />
      <trace from=".U4 > .EP_GND" to={NETS.GND} />

      {/* SHT31 Decoupling Capacitor (100nF 0402) */}
      <capacitor
        name="C_U4"
        capacitance="100nF"
        footprint="0402"
        pcbX="33mm"
        pcbY="-15mm"
      />
      <trace from=".C_U4 > .pos" to={NETS.V3_3} />
      <trace from=".C_U4 > .neg" to={NETS.GND} />
    </>
  );
};
