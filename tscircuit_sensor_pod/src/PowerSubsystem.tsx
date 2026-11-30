import React from "react";
import { NETS } from "./types";

/**
 * PowerSubsystem (Zone A: X from -42.5mm to +15mm)
 * - J1: Polarized 2-pin 2.0mm JST-PH battery input for Fanso ER14505 LiSOCl2 (3.6V nominal, 2700mAh)
 * - U1: Texas Instruments TPS62840DLYR ultra-low quiescent (60nA Iq) buck converter (SON-6)
 * - Supercapacitor buffer: Eaton 0.5F EDLC with 100-ohm inrush limit and Schottky diode
 * - Power decoupling: 10uF input/output MLCCs + 2.2uH shielded power inductor
 */
export const PowerSubsystem: React.FC = () => {
  return (
    <>
      {/* J1: 2-Pin Battery Input Header (Keystone / JST-PH 2.0mm) */}
      <chip
        name="J1"
        footprint="jst_ph2"
        pcbX="-34mm"
        pcbY="-14mm"
        pinLabels={{
          pin1: "POS",
          pin2: "NEG",
        }}
      />
      <trace from=".J1 > .POS" to={NETS.VBAT} />
      <trace from=".J1 > .NEG" to={NETS.GND} />

      {/* U1: TI TPS62840DLYR 60nA Iq Buck PMIC (SON-6) */}
      <chip
        name="U1"
        footprint="son6"
        pcbX="-20mm"
        pcbY="-6mm"
        pinLabels={{
          pin1: "VIN",
          pin2: "GND",
          pin3: "EN",
          pin4: "VOS",
          pin5: "MODE",
          pin6: "SW",
        }}
      />
      <trace from=".U1 > .VIN" to={NETS.VBAT} />
      <trace from=".U1 > .GND" to={NETS.GND} />
      <trace from=".U1 > .EN" to={NETS.VBAT} />
      <trace from=".U1 > .VOS" to={NETS.V3_3} />
      <trace from=".U1 > .MODE" to={NETS.GND} />
      <trace from=".U1 > .SW" to={NETS.SW_NODE} />

      {/* L1: 2.2uH Buck Power Inductor (0805 / LPS3015) */}
      <inductor
        name="L1"
        inductance="2.2uH"
        footprint="0805"
        pcbX="-14mm"
        pcbY="-6mm"
      />
      <trace from=".L1 > .left" to={NETS.SW_NODE} />
      <trace from=".L1 > .right" to={NETS.V3_3} />

      {/* C_IN: 10uF 0603 MLCC Battery Input Decoupling */}
      <capacitor
        name="C_U1_IN"
        capacitance="10uF"
        footprint="0603"
        pcbX="-24mm"
        pcbY="-10mm"
      />
      <trace from=".C_U1_IN > .pos" to={NETS.VBAT} />
      <trace from=".C_U1_IN > .neg" to={NETS.GND} />

      {/* C_OUT: 10uF 0603 MLCC Regulated 3.3V Output Filter */}
      <capacitor
        name="C_U1_OUT"
        capacitance="10uF"
        footprint="0603"
        pcbX="-14mm"
        pcbY="-10mm"
      />
      <trace from=".C_U1_OUT > .pos" to={NETS.V3_3} />
      <trace from=".C_U1_OUT > .neg" to={NETS.GND} />

      {/* Supercapacitor Inrush Limiting Resistor (100 ohm 0805) */}
      <resistor
        name="R_LIMIT"
        resistance="100"
        footprint="0805"
        pcbX="-28mm"
        pcbY="0mm"
      />
      <trace from=".R_LIMIT > .left" to={NETS.VBAT} />
      <trace from=".R_LIMIT > .right" to={NETS.VCAP_BUFFER} />

      {/* C_SUPER: 0.5F 3.3V EDLC Pulse Supercapacitor (Eaton HV0810-2R7105-R) */}
      <capacitor
        name="C_SUPER"
        capacitance="0.5F"
        footprint="cap_radial_d8"
        pcbX="-25mm"
        pcbY="7mm"
      />
      <trace from=".C_SUPER > .pos" to={NETS.VCAP_BUFFER} />
      <trace from=".C_SUPER > .neg" to={NETS.GND} />

      {/* D_CLAMP: Low-Vf Schottky Diode (PMEG2005) delivering burst current to TPS62840 */}
      <chip
        name="D_CLAMP"
        footprint="sod323"
        pcbX="-21mm"
        pcbY="0mm"
        pinLabels={{
          pin1: "ANODE",
          pin2: "CATHODE",
        }}
      />
      <trace from=".D_CLAMP > .ANODE" to={NETS.VCAP_BUFFER} />
      <trace from=".D_CLAMP > .CATHODE" to={NETS.VBAT} />
    </>
  );
};
