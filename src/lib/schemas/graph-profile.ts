import { z } from 'zod'

const ProfileTextSchema = z.union([z.string().max(2_048), z.null()])
const ProfileArraySchema = z.union([z.array(z.string().max(256)).max(100), z.null()])

export const GraphMeProfilePatchSchema = z.object({
  displayName: ProfileTextSchema.optional(),
  givenName: ProfileTextSchema.optional(),
  surname: ProfileTextSchema.optional(),
  jobTitle: ProfileTextSchema.optional(),
  department: ProfileTextSchema.optional(),
  officeLocation: ProfileTextSchema.optional(),
  mobilePhone: ProfileTextSchema.optional(),
  businessPhones: ProfileArraySchema.optional(),
  preferredLanguage: ProfileTextSchema.optional(),
  city: ProfileTextSchema.optional(),
  state: ProfileTextSchema.optional(),
  country: ProfileTextSchema.optional(),
  streetAddress: ProfileTextSchema.optional(),
  postalCode: ProfileTextSchema.optional(),
  aboutMe: ProfileTextSchema.optional(),
  mySite: ProfileTextSchema.optional(),
  preferredName: ProfileTextSchema.optional(),
  skills: ProfileArraySchema.optional(),
  interests: ProfileArraySchema.optional(),
  pastProjects: ProfileArraySchema.optional(),
  responsibilities: ProfileArraySchema.optional(),
  schools: ProfileArraySchema.optional(),
}).refine((value) => Object.keys(value).length > 0, {
  message: 'No editable fields supplied',
})
