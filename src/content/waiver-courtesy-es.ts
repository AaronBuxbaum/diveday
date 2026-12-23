/** `{shop}` stands for the shop's name in both languages. */
export const RELEASE_COURTESY_ES: readonly (readonly [english: string, spanish: string])[] = [
  [
    "Release of Liability, Waiver of Claims, and Assumption of Risk",
    "Exención de responsabilidad, renuncia a reclamaciones y asunción de riesgos",
  ],
  [
    "I understand that scuba diving, snorkeling, and boat travel carry inherent risks — including changing weather and sea conditions, boat and equipment handling, marine life, decompression illness, barotrauma, and other hazards that can lead to serious injury or death.",
    "Entiendo que el buceo, el snorkel y los traslados en barco conllevan riesgos inherentes, entre ellos los cambios del clima y del mar, el manejo del barco y del equipo, la vida marina, la enfermedad descompresiva, el barotrauma y otros peligros que pueden causar lesiones graves o la muerte.",
  ],
  [
    "I confirm that I am in good physical and mental condition to dive, that I am not diving under the influence of alcohol or drugs, and that I will tell the crew before departure if my health, certification, or comfort changes.",
    "Confirmo que estoy en buenas condiciones físicas y mentales para bucear, que no buceo bajo los efectos del alcohol ni de las drogas y que avisaré a la tripulación antes de salir si cambia mi salud, mi certificación o lo cómodo que me siento.",
  ],
  [
    "I agree to follow all briefings and instructions from the crew, to use the equipment as trained, to dive within the limits of my certification and experience, and to end any dive I am not comfortable with.",
    "Me comprometo a seguir todas las charlas previas y las instrucciones de la tripulación, a usar el equipo como me enseñaron, a bucear dentro de los límites de mi certificación y mi experiencia, y a terminar cualquier inmersión en la que no me sienta cómodo.",
  ],
  [
    "Knowing these risks, I voluntarily assume full responsibility for them and, to the fullest extent permitted by law, release and hold harmless the dive shop, its staff, boat crew, and vessel from any claim arising from my participation, except for injury caused by their gross negligence or willful misconduct.",
    "Conociendo estos riesgos, asumo voluntariamente toda la responsabilidad por ellos y, en la máxima medida que permita la ley, libero y eximo de responsabilidad al centro de buceo, a su personal, a la tripulación y a la embarcación frente a cualquier reclamación que surja de mi participación, salvo por lesiones causadas por su negligencia grave o su conducta dolosa.",
  ],
  [
    "I have read this release in full, understand it, and agree to it freely.",
    "He leído esta exención completa, la entiendo y la acepto libremente.",
  ],
  [
    "I understand that scuba diving, snorkeling, and riding a dive boat offshore carry inherent risks, including changing weather and sea conditions, boat and equipment handling, marine life, decompression illness, and barotrauma, and that these can lead to serious injury or death.",
    "Entiendo que el buceo, el snorkel y navegar mar adentro en un barco de buceo conllevan riesgos inherentes, entre ellos los cambios del clima y del mar, el manejo del barco y del equipo, la vida marina, la enfermedad descompresiva y el barotrauma, y que pueden causar lesiones graves o la muerte.",
  ],
  [
    "I confirm that I am fit to dive, that I am not diving under the influence of alcohol or drugs, and that I will tell the crew before departure if my health, certification, or comfort changes, or if I plan to fly within 24 hours of my last dive.",
    "Confirmo que estoy en condiciones de bucear, que no buceo bajo los efectos del alcohol ni de las drogas y que avisaré a la tripulación antes de salir si cambia mi salud, mi certificación o lo cómodo que me siento, o si pienso volar en las 24 horas siguientes a mi última inmersión.",
  ],
  [
    "The answers I gave on the diver medical questionnaire that accompanies this release are true and complete, and I will tell {shop} if they change.",
    "Las respuestas que di en el cuestionario médico del buceador que acompaña a esta exención son verdaderas y completas, y avisaré a {shop} si cambian.",
  ],
  [
    "I agree to follow every briefing and instruction from the captain and crew, to stay with my buddy, to use the equipment as trained, to dive within the limits of my certification and experience, and to end any dive I am not comfortable with.",
    "Me comprometo a seguir cada charla previa e instrucción del capitán y de la tripulación, a permanecer con mi compañero de buceo, a usar el equipo como me enseñaron, a bucear dentro de los límites de mi certificación y mi experiencia, y a terminar cualquier inmersión en la que no me sienta cómodo.",
  ],
  [
    "I understand that the captain may change the site, shorten the day, or call off the trip for weather or sea conditions.",
    "Entiendo que el capitán puede cambiar el sitio, acortar el día o cancelar la salida por el clima o las condiciones del mar.",
  ],
  [
    "Knowing these risks, I voluntarily assume full responsibility for them and, to the fullest extent permitted by law, release and hold harmless {shop}, its staff, boat crew, and vessels from any claim arising from my participation, except for injury caused by their gross negligence or willful misconduct.",
    "Conociendo estos riesgos, asumo voluntariamente toda la responsabilidad por ellos y, en la máxima medida que permita la ley, libero y eximo de responsabilidad a {shop}, a su personal, a la tripulación y a sus embarcaciones frente a cualquier reclamación que surja de mi participación, salvo por lesiones causadas por su negligencia grave o su conducta dolosa.",
  ],
];

/**
 * Follows UHMS/DMSC's own Spanish form (10346 SPA, version date 2026-01-01), corrected where it
 * departs from the English a diver answers.
 */
export const MEDICAL_COURTESY_ES: {
  questionnaireId: string;
  version: number;
  byId: Record<string, string>;
} = {
  questionnaireId: "rstc",
  version: 3,
  byId: {
    q1: "He tenido problemas con los pulmones, la respiración, el corazón y/o la sangre que afectan mi rendimiento físico o mental normal.",
    q2: "Tengo más de 45 años.",
    q3: "Me cuesta realizar ejercicio moderado (por ejemplo, caminar 1,6 kilómetros/una milla en 14 minutos o nadar 200 metros/yardas sin descansar), o no he podido participar en una actividad física normal por razones de estado físico o de salud en los últimos 12 meses.",
    q4: "He tenido problemas con los ojos, los oídos, las fosas nasales/los senos paranasales o los dientes.",
    q5: "He tenido una cirugía en los últimos 12 meses, o tengo problemas continuos relacionados con una cirugía anterior.",
    q6: "He perdido el conocimiento, he tenido migrañas, convulsiones, un accidente cerebrovascular o una lesión importante en la cabeza, o padezco una lesión o enfermedad neurológica persistente. Tengo una condición médica en la que es posible un deterioro neurológico súbito.",
    q7: "Estoy en tratamiento (o lo he necesitado en los últimos cinco años) por problemas psicológicos, trastorno de la personalidad, ataques de pánico o una adicción a las drogas o al alcohol; o me han diagnosticado una discapacidad del aprendizaje o del desarrollo.",
    q8: "He tenido problemas de espalda, hernia, úlceras o diabetes.",
    q9: "He tenido problemas estomacales o intestinales, incluida diarrea reciente.",
    q10: "Actualmente tomo uno o más medicamentos con receta. (No hace falta incluir anticonceptivos, terapia hormonal sustitutiva de la menopausia ni medicación antipalúdica, salvo que sea mefloquina [Lariam].)",
    box_a: "CUADRO A - TENGO/HE TENIDO:",
    box_a_1:
      "Cirugía torácica, cirugía cardíaca, cirugía de válvulas cardíacas, un dispositivo médico implantado (por ejemplo, stent, marcapasos, neuroestimulador), neumotórax y/o enfermedad pulmonar crónica.",
    box_a_2:
      "Asma, sibilancias, alergias graves, fiebre del heno o vías respiratorias congestionadas en los últimos 12 meses que limitan mi actividad física/ejercicio.",
    box_a_3:
      "Un problema o enfermedad del corazón, como angina de pecho, dolor en el pecho al hacer esfuerzo, insuficiencia cardíaca, edema pulmonar por inmersión, infarto o accidente cerebrovascular, o tomo medicamentos para cualquier afección cardíaca.",
    box_a_4:
      "Bronquitis recurrente y tos actual en los últimos 12 meses, o me han diagnosticado enfisema.",
    box_a_5:
      "Síntomas que afectan mis pulmones, respiración, corazón y/o sangre en los últimos 30 días y que perjudican mi rendimiento físico o mental.",
    box_b: "CUADRO B - TENGO MÁS DE 45 AÑOS Y:",
    box_b_1: "Actualmente fumo o inhalo nicotina por otros medios.",
    box_b_2: "Tengo un nivel alto de colesterol.",
    box_b_3: "Tengo presión arterial alta.",
    box_b_4:
      "He tenido un familiar consanguíneo cercano que murió de forma súbita, o de enfermedad cardíaca o accidente cerebrovascular, antes de los 50 años, o tengo antecedentes familiares de enfermedad cardíaca antes de los 50 años (incluidos ritmos cardíacos anormales, enfermedad de las arterias coronarias o cardiomiopatía).",
    box_c: "CUADRO C - TENGO/HE TENIDO:",
    box_c_1: "Cirugía de los senos paranasales en los últimos 6 meses.",
    box_c_2:
      "Enfermedad del oído o cirugía del oído, pérdida de audición o problemas de equilibrio.",
    box_c_3: "Sinusitis recurrente en los últimos 12 meses.",
    box_c_4: "Cirugía ocular en los últimos 3 meses.",
    box_c_5: "Todavía me estoy recuperando de un procedimiento dental/oral reciente.",
    box_d: "CUADRO D - TENGO/HE TENIDO:",
    box_d_1: "Lesión en la cabeza con pérdida del conocimiento en los últimos 5 años.",
    box_d_2:
      "Lesión o enfermedad neurológica persistente, incluida la pérdida, reducción o cambio episódico y/o impredecible de la función o el rendimiento neurológico, cognitivo o motor.",
    box_d_3: "Migrañas recurrentes en los últimos 12 meses, o tomo medicamentos para prevenirlas.",
    box_d_4:
      "Desvanecimientos o desmayos (pérdida total/parcial del conocimiento) en los últimos 5 años.",
    box_d_5: "Epilepsia, ataques o convulsiones, o tomo medicamentos para prevenirlos.",
    box_e: "CUADRO E - TENGO/HE TENIDO:",
    box_e_1:
      "Problemas de salud conductual, mentales o psicológicos que requieren tratamiento médico/psiquiátrico.",
    box_e_2:
      "Depresión mayor, ideas suicidas, ataques de pánico o trastorno bipolar no controlado que requieren medicación/tratamiento psiquiátrico.",
    box_e_3:
      "Me han diagnosticado una condición de salud mental o un trastorno del aprendizaje/desarrollo que requiere atención continua o adaptaciones especiales.",
    box_e_4:
      "Una adicción a las drogas o al alcohol que requirió tratamiento en los últimos 5 años.",
    box_f: "CUADRO F - TENGO/HE TENIDO:",
    box_f_1:
      "Problemas de espalda recurrentes en los últimos 6 meses que limitan mi actividad diaria.",
    box_f_2: "Cirugía de espalda o de columna en los últimos 12 meses.",
    box_f_3:
      "Diabetes, controlada con medicamentos o con dieta, o diabetes gestacional en los últimos 12 meses.",
    box_f_4: "Una hernia no corregida que limita mis capacidades físicas.",
    box_f_5:
      "Úlceras activas o sin tratar, heridas problemáticas o cirugía de úlceras en los últimos 6 meses.",
    box_g: "CUADRO G - HE TENIDO:",
    box_g_1:
      "Cirugía de ostomía y no tengo autorización médica para nadar o hacer actividad física.",
    box_g_2: "Deshidratación que requirió intervención médica en los últimos 7 días.",
    box_g_3:
      "Úlceras estomacales o intestinales activas o sin tratar, o cirugía de úlceras en los últimos 6 meses.",
    box_g_4: "Acidez frecuente, regurgitación o enfermedad por reflujo gastroesofágico (ERGE).",
    box_g_5: "Colitis ulcerosa o enfermedad de Crohn activa o no controlada.",
    box_g_6: "Cirugía bariátrica en los últimos 12 meses.",
  },
};
